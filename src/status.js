// Item status model and transitions. Pure functions, table-tested.
//
//   open       asked, nothing claimed
//   claimed    the agent says it is done; its check has not passed yet
//   verified   its check passed on a build
//   regressed  was verified, check now fails
//   failing    open/claimed with a check that fails
//   unchecked  claimed but has no check: never counted as done
//   wontfix    human decision, with a reason

export const STATUSES = ['open', 'claimed', 'verified', 'regressed', 'failing', 'unchecked', 'wontfix'];

/** Display / sort order: what needs attention first. */
export const STATUS_ORDER = ['regressed', 'failing', 'unchecked', 'claimed', 'open', 'verified', 'wontfix'];

/**
 * Status after running a check.
 * @param {string} status
 * @param {'pass'|'fail'|'skip'} outcome
 * @returns {string}
 */
export function afterCheck(status, outcome) {
  if (status === 'wontfix' || outcome === 'skip') return status;
  if (outcome === 'pass') return 'verified';
  return status === 'verified' || status === 'regressed' ? 'regressed' : 'failing';
}

/**
 * Status after the agent claims the item is done.
 * @param {string} status
 * @param {boolean} hasCheck
 * @returns {string}
 */
export function afterClaim(status, hasCheck) {
  if (status === 'wontfix') throw new Error('wontfix items cannot be claimed; reopen first');
  if (status === 'verified') return 'verified';
  return hasCheck ? 'claimed' : 'unchecked';
}

/**
 * Status after the same request is raised again by the human.
 * A claim or a verification the human disagrees with is withdrawn (back to open);
 * statuses that already say "not fixed" stay as they are.
 * @param {string} status
 * @returns {string}
 */
export function afterReraise(status) {
  if (status === 'claimed' || status === 'unchecked' || status === 'verified') return 'open';
  return status;
}

/**
 * Status after a check is attached to an item.
 * @param {string} status
 */
export function afterCheckSet(status) {
  return status === 'unchecked' ? 'claimed' : status;
}

/**
 * Status after the check is removed.
 * @param {string} status
 */
export function afterCheckRemoved(status) {
  if (status === 'failing') return 'open';
  if (status === 'claimed' || status === 'verified' || status === 'regressed') return 'unchecked';
  return status;
}

/**
 * Counts as done only when verified (or deliberately wontfix).
 * @param {string} status
 */
export function isDone(status) {
  return status === 'verified';
}
