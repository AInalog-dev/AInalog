// Circuit plugin API v1 (RNL 0.3 / Spectre).
// Browser-only, static contract: plugins are sandboxed and return bounded JSON results.

export type PluginApiVersion = '1.0';
export type PluginRnlVersion = '0.3';
export type PluginPermission = 'read:circuit' | 'propose:edit';
export type PluginActionCategory = 'generator' | 'transformer' | 'analyzer' | 'layout' | 'other';
export type PluginActionOutput = 'proposal' | 'report' | 'annotations';
export type PluginActionPlacement = 'host' | 'plugin';
export type PluginTargetKind = 'instance' | 'net' | 'usage';
export type PluginTargetSelection = 'none' | 'optional' | 'required';
export type PluginOptionType = 'string' | 'number' | 'boolean' | 'enum';
export type PluginAnnotationSeverity = 'info' | 'warning' | 'error';

export interface PluginTarget {
  selection: PluginTargetSelection;
  kinds: PluginTargetKind[];
}

export interface PluginOption {
  id: string;
  label?: string;
  description?: string;
  type: PluginOptionType;
  default?: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  values?: string[];
}

export interface PluginAgent {
  callable: boolean;
  hint?: string;
  inputSchema?: Record<string, unknown> | null;
}

export interface PluginAction {
  id: string;
  title: string;
  description?: string;
  category: PluginActionCategory;
  target: PluginTarget;
  outputs: PluginActionOutput[];
  placement: PluginActionPlacement;
  timeoutMs: number;
  options: PluginOption[];
  agent: PluginAgent;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: PluginApiVersion;
  rnl: PluginRnlVersion;
  entry: string;
  description?: string;
  author?: string;
  license?: string;
  homepage?: string;
  permissions: PluginPermission[];
  contributes: {
    actions: PluginAction[];
  };
}

export interface PluginContextInstance {
  name: string;
  model: string;
  nodes: string[];
  params: Record<string, string>;
  symbol: string | null;
  at: {x: number; y: number; orient: string} | null;
}

export interface PluginContext {
  apiVersion: PluginApiVersion;
  plugin: {id: string; name: string; version: string};
  action: {id: string; title: string; category: PluginActionCategory};
  rnl: {language: PluginRnlVersion};
  document: {
    path: string;
    dialect: 'spectre';
    scope: {name: string; kind: 'top' | 'subckt'; text: string};
    instances: PluginContextInstance[];
    nets: {name: string}[];
    usages: {name: string}[];
  };
  selection: {kind: PluginTargetKind; name: string} | null;
  project: {
    libraryId: string | null;
    libraryName: string | null;
    cellId: string | null;
    cellName: string | null;
  } | null;
}

export type PluginOperation =
  | {
      op: 'instance.add';
      instance: {
        name: string;
        prefix?: string;
        model: string;
        nodes: string[];
        params?: Record<string, string | number | boolean>;
        x?: number;
        y?: number;
        orient?: string;
        symbol?: string;
      };
    }
  | {
      op: 'instance.update';
      instance: {
        name: string;
        newName?: string;
        model?: string;
        nodes?: string[];
        params?: Record<string, string | number | boolean>;
      };
    }
  | {op: 'instance.remove'; instance: {name: string}}
  | {op: 'instance.place'; instance: {name: string; x: number; y: number; orient?: string}}
  | {op: 'rnl.add'; statements: string[]};

export interface PluginProposal {
  operations: PluginOperation[];
}

export type PluginReport =
  | {title?: string; format: 'text'; body: string}
  | {title?: string; format: 'table'; rows: (string | number)[][]};

export interface PluginAnnotation {
  target: {kind: PluginTargetKind; name: string};
  label: string;
  severity?: PluginAnnotationSeverity;
  detail?: string;
}

export interface PluginResult {
  summary?: string;
  proposal?: PluginProposal;
  report?: PluginReport;
  annotations?: PluginAnnotation[];
  warnings?: string[];
}

export type PluginActionHandler = (
  context: PluginContext,
  options: Record<string, string | number | boolean>,
) => PluginResult | Promise<PluginResult>;

export interface PluginModule {
  actions?: Record<string, PluginActionHandler>;
  default?: PluginActionHandler;
}

export interface InstalledPlugin {
  id: string;
  manifest: PluginManifest;
  source: string;
  readme: string;
  sha256: string;
  enabled: boolean;
  installedAt: number;
}

export interface PluginCatalogAction {
  id: string;
  title: string;
  description: string;
  category: PluginActionCategory;
  target: PluginTarget;
  callable: boolean;
  hint: string;
  options: PluginOption[];
  input_schema: Record<string, unknown>;
}

export interface PluginCatalogPlugin {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  actions: PluginCatalogAction[];
}

export interface PluginCatalog {
  schema: 'chipdock.plugin-catalog.v1';
  revision: number;
  plugins: PluginCatalogPlugin[];
}

export type PluginAgentResultStatus = 'applied' | 'preview' | 'no_change' | 'error' | 'pending';

export interface PluginAgentResult {
  schema: 'chipdock.plugin-result.v1';
  invocation_id: string;
  plugin_id: string;
  action_id: string;
  status: PluginAgentResultStatus;
  applied: boolean;
  summary: string;
  warnings: string[];
  report?: PluginReport | null;
  annotations: PluginAnnotation[];
  target?: {kind: PluginTargetKind; name: string} | null;
  diff?: {added: number; removed: number};
  elapsedMs?: number;
  error?: {code: string; message: string};
}

export interface PluginAgentContext {
  apiVersion: PluginApiVersion;
  rnl: PluginRnlVersion;
  document: PluginContext['document'];
  selection: PluginContext['selection'];
  project: PluginContext['project'];
  plugin: {id: string; name: string; version: string};
  action: {id: string; title: string; category: PluginActionCategory};
}
