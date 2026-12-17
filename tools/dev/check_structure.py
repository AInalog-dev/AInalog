#!/usr/bin/env python3
"""Check architectural boundaries, cross-platform guards, and all static JS imports without installing packages."""
import ast,builtins,json,re,sys,subprocess,symtable
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(Path(__file__).resolve().parent))
from build import assets,web_payload
from upstream_sources import inspect_upstreams

IMPORT=re.compile(r'''(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(['"])([^'"\n]+)\1''')
POSIX_ONLY_PATTERNS = (
    (re.compile(r'\bos\.get(?:e)?uid\s*\('), 'Direct os.getuid/os.geteuid breaks Windows; use platform_compat.is_owner_private_file/dir'),
    (re.compile(r'\bselectors\.DefaultSelector\s*\('), 'Direct selectors.DefaultSelector on pipes breaks Windows; use platform_compat.read_bounded_pipes'),
    (re.compile(r'\bstart_new_session\s*=\s*True\b'), 'Direct start_new_session=True breaks Windows; use platform_compat.detached_popen_kwargs/isolated_popen_kwargs'),
    (re.compile(r"""['"]/usr/bin/ssh['"]"""), 'Hardcoded /usr/bin/ssh breaks Windows; use platform_compat.find_ssh_binary()'),
    (re.compile(r'core\.(?:hooksPath|attributesFile)=/dev/null'), 'Hardcoded /dev/null in Git config breaks Windows; use os.devnull / platform_compat.git_devnull()'),
)
COMPAT_MODULES = {
    'tools/dev/platform_compat.py',
    'tools/dev/check_structure.py',
}
INTERACTIVE_CLI_SUBPROCESS_ALLOWLIST = {
    'tools/dev/launch_connector.py',
    'tools/dev/preview_local_pages.py',
    'tools/dev/dev_server.py',
}
_PY_BUILTINS = frozenset(dir(builtins)) | {
    '__file__', '__name__', '__doc__', '__package__', '__spec__',
    '__annotations__', '__builtins__', '__cached__', '__loader__',
}

def _check_undefined_names(text, rel):
    table = symtable.symtable(text, rel, 'exec')
    mod_defs = {
        s.get_name() for s in table.get_symbols()
        if s.is_assigned() or s.is_imported() or s.is_parameter() or s.is_namespace()
    }
    def walk(tbl, enclosing):
        local_defs = {
            s.get_name() for s in tbl.get_symbols()
            if s.is_assigned() or s.is_imported() or s.is_parameter() or s.is_namespace()
        }
        avail = enclosing | local_defs
        for sym in tbl.get_symbols():
            name = sym.get_name()
            if sym.is_referenced() and not (sym.is_assigned() or sym.is_imported() or sym.is_parameter() or sym.is_namespace()):
                if name not in avail and name not in _PY_BUILTINS:
                    if tbl.get_type() == 'module' or (not sym.is_free() and sym.is_global()):
                        raise ValueError(f'Undefined Python name in {rel} ({tbl.get_name()}): {name!r}')
        next_enclosing = enclosing if tbl.get_type() == 'class' else avail
        for child in tbl.get_children():
            walk(child, next_enclosing)
    walk(table, mod_defs)

def _check_subprocess_stdin(tree, rel):
    if not rel.startswith('apps/') or rel in INTERACTIVE_CLI_SUBPROCESS_ALLOWLIST:
        return
    for node in ast.walk(tree):
        if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)):
            continue
        if node.func.attr not in ('run', 'Popen', 'check_output', 'check_call', 'call'):
            continue
        if not (isinstance(node.func.value, ast.Name) and node.func.value.id == 'subprocess'):
            continue
        kw_names = {kw.arg for kw in node.keywords if kw.arg is not None}
        has_unpack = any(kw.arg is None for kw in node.keywords)
        if 'stdin' in kw_names:
            continue
        if 'input' in kw_names:
            val = next(kw.value for kw in node.keywords if kw.arg == 'input')
            if not (isinstance(val, ast.Constant) and val.value is None) and not isinstance(val, ast.Name):
                continue
        if has_unpack:
            continue
        raise ValueError(
            f'Cross-platform guard ({rel}:{node.lineno}): subprocess.{node.func.attr}() must isolate stdin '
            '(pass stdin=subprocess.DEVNULL when input is absent/None to prevent Windows MCP stdin pipe deadlocks)'
        )

def check_cross_platform():
    checked = 0
    for root_name in ('apps', 'modules', 'tools'):
        base = ROOT / root_name
        if not base.is_dir():
            continue
        for path in sorted(base.rglob('*.py')):
            rel_path = path.relative_to(ROOT)
            rel = rel_path.as_posix()
            if any(part.startswith('.') or part in ('__pycache__', 'node_modules', 'scratch') for part in rel_path.parts):
                continue
            if rel in COMPAT_MODULES or rel.startswith('tools/sim/') or path.name.startswith('test_'):
                continue
            checked += 1
            text = path.read_text(encoding='utf-8')
            tree = ast.parse(text, filename=rel)
            _check_undefined_names(text, rel)
            _check_subprocess_stdin(tree, rel)
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    for alias in node.names:
                        if alias.name == 'fcntl':
                            raise ValueError(f'Cross-platform guard: {rel} imports fcntl directly; use platform_compat')
                elif isinstance(node, ast.ImportFrom) and node.module == 'fcntl':
                    raise ValueError(f'Cross-platform guard: {rel} imports from fcntl directly; use platform_compat')
            for pattern, reason in POSIX_ONLY_PATTERNS:
                if pattern.search(text):
                    raise ValueError(f'Cross-platform guard ({rel}): {reason}')
    if not (ROOT / 'Start AInalog.command').is_file():
        raise ValueError('Cross-platform guard: missing macOS launcher Start AInalog.command')
    for bat_name in ('Start AInalog.bat', 'Preview Local.bat'):
        bat_path = ROOT / bat_name
        if not bat_path.is_file():
            raise ValueError(f'Cross-platform guard: missing Windows launcher {bat_name}')
        raw = bat_path.read_bytes()
        if raw.count(b'\n') != raw.count(b'\r\n'):
            raise ValueError(f'Cross-platform guard: Windows launcher {bat_name} must use CRLF line endings')
    return checked

def imports(text):
    # Vendor JSDoc references upstream TypeScript sources not shipped at runtime.
    return IMPORT.finditer(re.sub(r'/\*[\s\S]*?\*/','',text))

def check():
    # Git index gitlinks remain available in a nonrecursive/shallow checkout.
    # Inspection is offline and never initializes or rewrites upstream sources.
    upstreams=inspect_upstreams(ROOT)
    cross_platform_checked=check_cross_platform()
    mapping=assets();count=0
    for path in mapping:
        if path.is_relative_to(ROOT/'submodules'):
            raise ValueError('Upstream source cannot be packaged as an application asset: '+str(path))
        if path.suffix not in ('.js','.mjs'):continue
        for match in imports(path.read_text(encoding='utf-8')):
            value=match[2]
            if not value.startswith('.'):continue
            target=(path.parent/value.split('?')[0].split('#')[0]).resolve()
            if not target.is_file():raise ValueError('Broken source import: '+str(path.relative_to(ROOT))+' -> '+value)
            if target not in mapping:raise ValueError('Import escapes public asset roots: '+str(target))
            if path.is_relative_to(ROOT/'modules') and not target.is_relative_to(ROOT/'modules'):
                raise ValueError('Shared module depends on an app: '+str(path))
            count+=1
    # Generated URLs must resolve under the static root, including compatibility entrypoints.
    from urllib.parse import urljoin,urlsplit
    output=web_payload()
    for name,data in output.items():
        if not name.endswith(('.js','.mjs')):continue
        for match in imports(data.decode('utf-8')):
            value=match[2]
            if not value.startswith('.'):continue
            resolved=urlsplit(urljoin('http://build/'+name,value)).path.lstrip('/')
            if resolved not in output:raise ValueError('Broken built import: '+name+' -> '+value)
    registry=json.loads((ROOT/'contracts/modules.v1.json').read_text(encoding='utf-8'))
    for module in registry['modules']:
        if not (ROOT/module['entry']).is_file():raise ValueError('Missing module entry: '+module['id'])
    return {'status':'passed','source_imports':count,'public_assets':len(mapping),'module_entries':len(registry['modules']),'cross_platform_files_checked':cross_platform_checked,'upstreams':upstreams}
if __name__=='__main__':print(json.dumps(check()))
