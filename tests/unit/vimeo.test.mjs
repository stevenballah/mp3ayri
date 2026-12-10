import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ytdlpUrl } from '../../utils/validation.js';

test('Vimeo video pages go through the public player', () => {
  const player = 'https://player.vimeo.com/video/1251800528';
  for (const u of ['https://vimeo.com/1251800528', 'https://www.vimeo.com/1251800528?share=copy#t=1', 'https://vimeo.com/channels/staffpicks/1251800528', 'https://vimeo.com/groups/abc/videos/1251800528']) assert.equal(ytdlpUrl(u), player, u);
  assert.equal(ytdlpUrl('https://vimeo.com/1251800528/0a1b2c3d4e'), `${player}?h=0a1b2c3d4e`);
  assert.equal(ytdlpUrl('https://vimeo.com/1251800528?h=0a1b2c3d4e'), `${player}?h=0a1b2c3d4e`);
});

test('other addresses are unchanged', () => {
  for (const u of ['https://vimeo.com/', 'https://vimeo.com/ondemand/film/123', player(), 'https://www.youtube.com/watch?v=x', 'https://notvimeo.com/123']) assert.equal(ytdlpUrl(u), u);
  function player() { return 'https://player.vimeo.com/video/1'; }
});
