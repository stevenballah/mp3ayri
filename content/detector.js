/*
 * MP3ayri detector entry point (content script, classic script).
 * Injected after media-scanner.js and observer.js. Exposes detect(), which the
 * popup calls through browser.scripting.executeScript().
 */
(() => {
  'use strict';
  const NS = (globalThis.__MP3AYRI__ = globalThis.__MP3AYRI__ || {});
  if (NS.detect) return;

  NS.detect = async function detect(options = {}) {
    const result = await NS.scanner.scan(options);
    if (options.observe !== false) NS.observer.start(result.items);
    else NS.observer.remember(result.items);
    return result;
  };
})();
