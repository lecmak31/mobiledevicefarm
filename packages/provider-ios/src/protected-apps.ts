/** Removing WDA infrastructure breaks control for later sessions. */
export function isProtectedIosApp(bundle: string, wda: { bundle: string; testRunnerBundle: string }): boolean {
  return bundle === wda.bundle || bundle === wda.testRunnerBundle || bundle.endsWith('.xctrunner');
}
