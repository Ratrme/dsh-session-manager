/**
 * dsh-session-manager — pure path helpers matching DSH's `projectKey` /
 * `encodeSegment` (packages/session/session-persistence-jsonl/src/format.ts).
 * No filesystem access; white-box testable.
 */

/**
 * Build the readable directory key for a project path, matching DSH's
 * `projectKey`: filesystem/drive separators collapse to a single `-`, safe
 * code units pass through, unsafe ones use a `~XXXX` escape, leading `-` are
 * stripped, and the result is bounded then wrapped in `--`.
 * @param {string} cwd - an absolute path.
 * @returns {string} e.g. `--D-Desktop-Chat--`.
 */
export function workspaceDirName(cwd) {
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const ch = cwd[i]
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + cwd.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  const slug = readable.replace(/^-+/, '') || 'root'
  return `--${slug.slice(0, 251)}--`
}

/**
 * Encode a session id to one safe path segment, matching DSH `encodeSegment`.
 * Session ids are `session-<uuid>` (all safe), so this is normally an identity.
 * @param {string} id - the session id.
 * @returns {string} the encoded segment.
 */
export function encodeSegment(id) {
  let out = ''
  for (let i = 0; i < id.length; i++) {
    const ch = id[i]
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
    else out += '~' + id.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}
