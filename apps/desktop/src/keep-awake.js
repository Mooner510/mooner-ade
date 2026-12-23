// "일하는 동안 잠자기 방지": while an agent works (the server says when, local-server/src/index.js tellAwake) the PC does not go to sleep from being left
// alone; the screen may still turn off. On battery it never holds the PC awake: an empty battery ends the work anyway. Closing the lid sleeps as always.
export function createKeepAwake({ powerSaveBlocker, powerMonitor }) {
  let wanted = false, blocker = null;
  const apply = () => {
    const on = wanted && !powerMonitor.isOnBatteryPower();
    if (on === (blocker !== null)) return;
    if (on) blocker = powerSaveBlocker.start('prevent-app-suspension');
    else { powerSaveBlocker.stop(blocker); blocker = null; }
  };
  powerMonitor.on('on-battery', apply); powerMonitor.on('on-ac', apply);
  return { set(on) { wanted = on === true; apply(); }, active: () => blocker !== null };
}
