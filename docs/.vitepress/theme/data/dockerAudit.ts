export type ToolSnapshot = { meta: Record<string, string>; body: string };
export type ImageLocks = Record<string, string>;
const pinnedImage = /^[a-z0-9][a-z0-9._:/-]*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?@sha256:[0-9a-f]{64}$/;

// Only publish immutable image references. Other .env.versions entries stay on the build host.
export function parseImageLocks(source: string): ImageLocks {
  const locks: ImageLocks = {};
  for (const line of source.split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*_IMAGE)=(.*)$/.exec(line.trim());
    if (match && pinnedImage.test(match[2])) locks[match[1]] = match[2];
  }
  return locks;
}

export function parseToolSnapshot(raw: string): ToolSnapshot {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
  const meta: Record<string, string> = {};
  if (!match) return { meta, body: raw.trim() };
  for (const field of match[1].split(/\r?\n/)) {
    const i = field.indexOf(':');
    if (i > 0) meta[field.slice(0, i).trim()] = field.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return { meta, body: match[2].trim() };
}

type CatalogEntry = { mode: string; images: { digestKey?: string }[] };
export const resultLabels = {
  verified: '断言通过', partial: '部分验证', documented: '未采集',
  unsupported: '不适用', failed: '验证失败', incomplete: '证据不完整',
};
export const lockLabels = {
  matched: '与版本锁一致', mismatch: '与版本锁不符', tag: '仅有镜像标签',
  absent: '未记录摘要', na: '不适用', unknown: '未找到对应锁',
};

function checkLock(image: string, entry: CatalogEntry, locks: ImageLocks): keyof typeof lockLabels {
  if (entry.mode === 'native' || entry.mode === 'browser' || image === 'not-applicable') return 'na';
  if (!image || image === 'null') return 'absent';
  if (!pinnedImage.test(image)) return image.includes('@') ? 'mismatch' : 'tag';
  // The first catalog entry is the captured server or builder. A runtime or base image
  // from another stage cannot attest to this image.
  const key = entry.images[0]?.digestKey;
  if (!key || !locks[key]) return 'unknown';
  return image === locks[key] ? 'matched' : 'mismatch';
}

export function auditTools(entry: CatalogEntry, records: {
  inventory: ToolSnapshot; session: ToolSnapshot; assertion: ToolSnapshot;
}, locks: ImageLocks, validateOrigin: (record: unknown) => void) {
  const { meta, body } = records.assertion;
  const image = meta.dockerImage ?? '';
  const lock = checkLock(image, entry, locks);
  const environment = entry.mode === 'native' ? 'Windows 原生' : entry.mode === 'browser' ? '浏览器'
    : entry.mode === 'custom-image' ? '自建容器镜像' : '容器';
  const all = Object.values(records);
  const hasOrigin = all.some(row => Object.hasOwn(row.meta, 'origin') || Object.hasOwn(row.meta, 'imageId'));
  function sourceLabel(): string | null {
    if (!hasOrigin) return null;
    if (!/^sha256:[a-f0-9]{64}$/.test(meta.imageId) ||
        all.some(row => row.meta.origin !== meta.origin || row.meta.imageId !== meta.imageId ||
          row.meta.capturedAt !== meta.capturedAt)) return null;
    try {
      const origin = JSON.parse(meta.origin);
      validateOrigin(origin);
      const platform = origin.execution === 'local-wsl' ? 'WSL' : 'GitHub Actions';
      const engine = origin.engine.name === 'podman' ? 'Podman' : 'Docker';
      return platform + ' · ' + engine + ' ' + origin.engine.version + (origin.engine.rootless ? ' · Rootless' : '');
    } catch {
      return null;
    }
  }
  const originLabel = sourceLabel();
  function result(): keyof typeof resultLabels {
    if (entry.mode === 'browser' || meta.status === 'unsupported') return 'unsupported';
    if (all.some(row => ['failed', 'error'].includes(row.meta.status)) || /^FAIL\b/m.test(body)) return 'failed';
    if (meta.status === 'documented') return 'documented';
    if (meta.status === 'partial') return 'partial';
    if (hasOrigin && !originLabel) return 'incomplete';
    if (all.some(row => row.meta.status === 'verified' && /^-?[1-9]\d*$/.test(row.meta.exitCode))) return 'failed';
    if (!image || image === 'null' || image === 'not-applicable' ||
      all.some(row => !row.body || row.meta.status !== 'verified' || row.meta.exitCode !== '0' ||
        !Number.isFinite(Date.parse(row.meta.capturedAt)) || row.meta.dockerImage !== image) ||
      !/(?:^|\n)RESULT: (?:all assertions passed|verified)$/.test(body)) return 'incomplete';
    return 'verified';
  }
  const status = result();
  const executed = status === 'verified' || status === 'failed' || status === 'partial';
  return {
    status, environment, lock, image, originLabel,
    exitCode: executed && /^-?\d+$/.test(meta.exitCode) ? meta.exitCode : null,
    capturedAt: executed && Number.isFinite(Date.parse(meta.capturedAt)) ? meta.capturedAt : null,
  };
}
