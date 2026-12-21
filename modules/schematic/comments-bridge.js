// Pure zero-DOM helpers for reading native RNL 0.6.6 `@RNL(type="comment")` records
// from an RNL Document and formatting them for clipboard export or AI Agent prompts.

/** Extract raw `@RNL(type="comment"...)` blocks from open Document files. */
export function extractRawCommentRecords(rnlDoc) {
  if (!rnlDoc?.files?.length) return '';
  const blocks = [];
  for (const file of rnlDoc.files) {
    const text = typeof file?.text === 'string' ? file.text : '';
    if (!text.includes('@RNL') || !/type\s*=\s*"comment"/i.test(text)) continue;
    const lines = text.split(/\r?\n/);
    let capturing = false;
    let depth = 0;
    let buf = [];
    for (const line of lines) {
      if (!capturing) {
        if (/^\s*(?:\/\/|\*|;)\s*@RNL\s*\([^)]*type\s*=\s*"comment"/i.test(line)) {
          capturing = true;
          buf = [line];
          depth = (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
          if (depth <= 0 && line.includes('}')) {
            blocks.push(buf.join('\n'));
            capturing = false;
            buf = [];
            depth = 0;
          }
        }
      } else {
        buf.push(line);
        depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
        if (depth <= 0) {
          blocks.push(buf.join('\n'));
          capturing = false;
          buf = [];
          depth = 0;
        }
      }
    }
    if (buf.length) blocks.push(buf.join('\n'));
  }
  return blocks.join('\n\n');
}

/** Build a structured AI modification prompt directly from native RNL 0.6.6 comment threads. */
export function buildNativeCommentsAiPrompt(rnlDoc, levelIndex = 0) {
  const level = rnlDoc?.levels?.[levelIndex];
  const comments = Array.isArray(level?.comments) ? level.comments : [];
  const openComments = comments.filter((c) => !c.resolved);
  const activeList = openComments.length ? openComments : comments;
  if (!activeList.length) return '';

  const levelTitle = level?.title || rnlDoc?.files?.[0]?.name || '当前原理图';
  const lines = [`请根据我在原理图（${levelTitle}）上添加的原生 RNL 批注和手绘标记，直接修改对应的网表与原理图：`];
  activeList.forEach((c, idx) => {
    const anchor = c.anchor ? `[对象 ${c.anchor}] ` : '';
    const layer = c.layer ? `(${c.layer}) ` : '';
    const marks = Array.isArray(c.marks) && c.marks.length ? ` [含 ${c.marks.length} 处矢量图形/手绘标记]` : '';
    const text = String(c.text || '').trim() || '(仅手绘草图圈注)';
    lines.push(`${idx + 1}. ${anchor}${layer}${text}${marks}`);
  });
  const rawRecords = extractRawCommentRecords(rnlDoc);
  if (rawRecords) {
    lines.push('', '原始 @RNL(type="comment") 记录：', '```rnl', rawRecords, '```');
  }
  return lines.join('\n');
}

/** Format a compact label for the currently selected RNL schematic object. */
export function formatSelectedTargetLabel(rnlDoc, selIndex) {
  if (!rnlDoc || selIndex === null || selIndex === undefined) return '';
  const obj = rnlDoc.objects?.[selIndex];
  if (!obj || !obj.name) return '';
  if (obj.kind === 'instance') return `#${obj.name}`;
  if (obj.kind === 'net') return `&${obj.name}`;
  return obj.name;
}

/** Serialize comment records into standard `@RNL(type="comment")` comment syntax. */
export function formatCommentsAsRnl(comments = []) {
  if (!comments.length) return '';
  return comments
    .map((c, idx) => {
      const safeText = String(c.text || '').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
      const anchor = c.anchor || c.target || '';
      const anchorAttr = anchor ? `, anchor="${String(anchor).replace(/"/g, '\\"')}"` : '';
      const layerAttr = c.layer || c.color ? `, layer="${String(c.layer || c.color).replace(/"/g, '\\"')}"` : '';
      const id = c.id || `c${idx + 1}`;
      return `// @RNL(type="comment", id="${id}"${anchorAttr}${layerAttr}) { @TEXT("${safeText}") }`;
    })
    .join('\n');
}
