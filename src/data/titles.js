// Turns a model id into the name people know.
const UPPER = { gpt: 'GPT', glm: 'GLM', oss: 'OSS', ai: 'AI' };
const cap = (w) => UPPER[w] || (w ? w[0].toUpperCase() + w.slice(1) : w);

export function modelTitle(id) {
  let s = String(id || '').trim();
  if (!s || s === 'unknown') return 'Unknown model';
  s = s.slice(s.lastIndexOf('/') + 1).replace(/\[[^\]]*\]$/, '');
  if (/\s/.test(s)) return s;
  s = s.replace(/[-@](20\d{2}-?\d{2}-?\d{2})$/, '').replace(/-latest$/, '');
  const low = s.toLowerCase();
  let m = /^claude-([a-z]+)-(\d+)(?:[-.](\d{1,2}))?(?:-(.+))?$/.exec(low);
  if (m) return `Claude ${cap(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ''}${m[4] ? ` ${m[4].split('-').map(cap).join(' ')}` : ''}`;
  m = /^claude-(\d+)(?:[-.](\d{1,2}))?-([a-z]+)$/.exec(low);
  if (m) return `Claude ${cap(m[3])} ${m[1]}${m[2] ? `.${m[2]}` : ''}`;
  if (/^o\d/.test(low)) return low;
  m = /^gpt-([\d.]+[a-z]?)(?:-(.+))?$/.exec(low);
  if (m) return `GPT-${m[1]}${m[2] ? ` ${m[2].split('-').map(cap).join(' ')}` : ''}`;
  return low.split(/[-_]/).filter(Boolean).map(cap).join(' ');
}
