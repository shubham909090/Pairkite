// macOS can return only the application name for every window. In that case
// inspect only the fixture process's unique background window, then require
// the randomized title in the accessibility tree before using any controls.
export function fixtureTarget(windows, pid, title) {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('Missing fixture process');
  const owned = windows.filter(w => w.pid === pid);
  const named = owned.filter(w => w.title === title);
  if (named.length === 1) return named[0];
  if (process.platform === 'darwin' && !named.length) {
    const background = owned.filter(w => w.focused === false);
    if (background.length === 1 && owned.some(w => w.focused === true)) return background[0];
  }
  throw new Error('Could not uniquely identify the fixture window');
}

export function verifyFixtureTitle(target, title, controls) {
  if (target.title !== title && !controls.some(c => c.name === title && /^(webarea|window|group)$/.test(c.role))) {
    throw new Error('The accessible document did not match the fixture title');
  }
}
