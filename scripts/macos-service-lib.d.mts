export const SERVICE_LABEL: string;
export function defaultServicePaths(home?: string): {
  launchAgentsDir: string;
  plistPath: string;
  logPath: string;
};
export function renderLaunchAgentPlist(options: {
  executablePath: string;
  logPath: string;
}): string;
