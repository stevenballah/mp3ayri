/**
 * Where users download the Download Helper. Derived from the manifest's
 * homepage_url (your GitHub repository), so publishing a GitHub Release with
 * MP3ayri-Helper-Setup.exe attached is all that is needed.
 */
export const HELPER_EXE_NAME = 'MP3ayri-Helper-Setup.exe';

export function helperLinks() {
  const home = String(browser.runtime.getManifest().homepage_url || '').replace(/\/+$/, '');
  return {
    releases: `${home}/releases/latest`,
    windowsExe: `${home}/releases/latest/download/${HELPER_EXE_NAME}`,
    installGuide: `${home}/blob/main/INSTALL.md`,
  };
}
