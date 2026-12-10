import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { helperUrlFor } from '../../utils/validation.js';

// The scanner is a classic content script: run it in a sandbox.
const ctx = vm.createContext({ URL });
vm.runInContext(readFileSync(new URL('../../content/media-scanner.js', import.meta.url), 'utf8'), ctx);
const { tiktokVideoUrl } = ctx.__MP3AYRI__.scanner;

const ID = '7106594312292453675';
const VIDEO = `https://www.tiktok.com/@_/video/${ID}`;
const at = (url) => new URL(url);
const player = ({ boxId, hrefs = [], videos = 1 } = {}) => ({
  closest: () => (boxId ? { id: boxId } : null),
  parentElement: {
    tagName: 'DIV',
    parentElement: null,
    querySelectorAll: (s) => (s === 'video' ? Array(videos).fill({}) : hrefs.map((h) => ({ getAttribute: () => h }))),
  },
});

test('TikTok feed: the video is identified by its player, link or page', () => {
  const feed = at('https://www.tiktok.com/');
  assert.equal(tiktokVideoUrl(player({ boxId: `xgwrapper-0-${ID}` }), feed), VIDEO);
  assert.equal(tiktokVideoUrl(player({ hrefs: [`/@someone/video/${ID}`] }), feed), VIDEO);
  assert.equal(tiktokVideoUrl(player(), at(`https://www.tiktok.com/@a/video/${ID}`)), VIDEO);
  assert.equal(tiktokVideoUrl(player(), at(`https://www.tiktok.com/embed/v2/${ID}`)), VIDEO);
});

test('TikTok feed: never guesses, and ignores other sites', () => {
  const feed = at('https://www.tiktok.com/foryou');
  assert.equal(tiktokVideoUrl(player(), feed), '');
  assert.equal(tiktokVideoUrl(player({ hrefs: [`/@a/video/${ID}`, '/@b/video/7106594312292453999'] }), feed), '');
  assert.equal(tiktokVideoUrl(player({ hrefs: [`/@a/video/${ID}`], videos: 2 }), feed), '');
  assert.equal(tiktokVideoUrl(player({ boxId: `xgwrapper-0-${ID}` }), at('https://nottiktok.com/')), '');
});

test('helperUrlFor: item page first, then the tab, but not a bare TikTok feed', () => {
  assert.equal(helperUrlFor({ pageUrl: VIDEO }, 'https://www.tiktok.com/'), VIDEO);
  for (const u of ['https://www.tiktok.com/', 'https://www.tiktok.com/foryou?lang=en', 'https://www.tiktok.com/@a']) assert.equal(helperUrlFor({}, u), '', u);
  for (const u of [`https://www.tiktok.com/@a/video/${ID}`, 'https://www.tiktok.com/@a/live', 'https://www.youtube.com/watch?v=x']) assert.equal(helperUrlFor({}, u), u);
});
