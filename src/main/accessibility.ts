// macOS Accessibility permission, the three things the window may ask for:
//   status    a silent reading (never prompts, safe to poll)
//   open      only from the person's click: list this exact app in Settings once, then open the one fixed pane
//   relaunch  only with no session or invite in progress; macOS often applies a new grant only after a restart
// Other platforms need no permission and always read as trusted.

/** The only URL this module ever opens. Nothing from the renderer reaches it. */
export const ACCESSIBILITY_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';

export interface AccessibilityDeps {
  platform: NodeJS.Platform;
  /** systemPreferences.isTrustedAccessibilityClient */
  isTrusted: (prompt: boolean) => boolean;
  /** shell.openExternal */
  openUrl: (url: string) => Promise<void> | void;
  busy: () => boolean;
  relaunch: () => void;
}

export function createAccessibility(deps: AccessibilityDeps) {
  const mac = deps.platform === 'darwin';
  let prompted = false;
  return {
    status(): boolean {
      return !mac || deps.isTrusted(false);
    },
    async open(): Promise<boolean> {
      if (!mac || deps.isTrusted(false)) return true;
      // The prompting call is what adds this app (this path, this signature) to the Settings list.
      // Once per launch is enough; after that, just bring the pane back.
      if (!prompted) {
        prompted = true;
        deps.isTrusted(true);
      }
      await deps.openUrl(ACCESSIBILITY_SETTINGS_URL);
      return deps.isTrusted(false);
    },
    relaunch(): boolean {
      if (!mac || deps.busy()) return false;
      deps.relaunch();
      return true;
    },
  };
}
