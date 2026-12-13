import {MainObserver} from './post-install-startup-recovery-fixture.mjs';

// On Darwin closing the last window leaves the app resident. Use the same
// normal Quit path as desktop-ci-smoke, on this launch's own process only.
export async function quitMacTest(child, log) {
  const url = log.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/)?.[1];
  if (!url) throw Error('No main inspector for macOS test process');
  const observer = await MainObserver.connect(url);
  try {
    if (await observer.evaluate('process.pid') !== child.pid) throw Error('Unexpected main process');
    await observer.evaluate('setTimeout(()=>process.mainModule.require("electron").app.quit(),0);true');
  } finally { observer.close(); }
}
