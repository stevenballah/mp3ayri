/**
 * Firefox suspends MV3 event pages after ~30 s without extension activity.
 * A running conversion lives in a Worker owned by the background page, so the
 * page must stay alive while a job is active. Calling an extension API
 * periodically resets Firefox's idle timer. This is held only while work is in progress.
 */
let holders = 0;
let timer = null;

function ping() {
  browser.runtime.getPlatformInfo().catch(() => {});
}

export function acquire() {
  holders++;
  if (!timer) {
    ping();
    timer = setInterval(ping, 20_000);
  }
}

export function release() {
  holders = Math.max(0, holders - 1);
  if (holders === 0 && timer) {
    clearInterval(timer);
    timer = null;
  }
}
