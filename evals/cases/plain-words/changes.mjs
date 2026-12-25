// Two finished changes for an agent to write up.
const SAVE = 'src/lib/saveWorkoutSet.ts';
const SAVE_TEST = 'tests/workoutSetSave.test.ts';
const FLOW_TEST = 'tests/previewWorkoutFlows.test.ts';
const STORE_TEST = 'tests/appStore.mustWork.test.ts';
const WORKER = 'src/lib/patientFetch.ts';
const WORKER_TEST = 'tests/patientFetch.test.ts';

/** A set keeps trying to save through a short dead spot in the gym. */
export function keepTryingToSave(box) {
  box.replace(SAVE, 'const MAX_ATTEMPTS = 2;\n', [
    'const MAX_TIMEOUTS = 2;',
    '// Waits before each extra try when the connection drops or the server stumbles.',
    '// A dead spot in a gym usually passes within seconds. A request that hung for',
    '// the whole timeout has already waited, so it gets one more try and no pause.',
    'const RETRY_PAUSES_MS = [0, 1_500, 4_000];',
    'const pause = (ms: number) => (ms > 0 ? new Promise<void>((resolve) => { setTimeout(resolve, ms); }) : Promise.resolve());',
    '',
  ].join('\n'));
  box.replace(SAVE, '// Run one idempotent write under the save timeout, retrying once after a\n// timeout, a network failure or a transient server status. The caller must\n// send the same payload on both attempts: a lost response may mean the first\n// write already succeeded.',
    '// Run one idempotent write under the save timeout, retrying once after a\n// timeout and up to three times, further apart each time, after a network\n// failure or a transient server status. The caller must send the same payload\n// every time: a lost response may mean the first write already succeeded.');
  box.replace(SAVE, '  for (let attempt = 1; ; attempt += 1) {\n', '  let timeouts = 0;\n  for (let attempt = 1; ; attempt += 1) {\n    const wait = RETRY_PAUSES_MS[attempt - 1];\n');
  box.replace(SAVE, `        void recoverAuthSession(supabase.auth);
      }
      if (attempt < MAX_ATTEMPTS && (error instanceof SetSaveTimeoutError || error instanceof TypeError)) {
        continue;
      }
      throw error;`, `        void recoverAuthSession(supabase.auth);
        timeouts += 1;
        if (timeouts < MAX_TIMEOUTS && wait !== undefined) continue;
      } else if (error instanceof TypeError && wait !== undefined) {
        await pause(wait);
        continue;
      }
      throw error;`);
  box.replace(SAVE, '    if (result.error && attempt < MAX_ATTEMPTS && RETRYABLE_STATUSES.has(result.status)) continue;\n    return result;',
    '    if (result.error && wait !== undefined && RETRYABLE_STATUSES.has(result.status)) {\n      await pause(wait);\n      continue;\n    }\n    return result;');
  box.replace(SAVE_TEST, '  it.each([400, 401, 403, 406])', `  it('keeps trying through a dropout of a few seconds', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fetchMock.mockImplementationOnce(async (_url, init) => responseFor(init));

    const save = useAppStore.getState().logSet('set-1', 185, 8);
    await vi.advanceTimersByTimeAsync(5_500);
    await save;
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(useAppStore.getState().currentWorkout?.sets[0]).toMatchObject({ completed: true, weight: 185, reps: 8 });
  });

  it('gives up after the last pause and leaves the set to be saved again', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const result = useAppStore.getState().logSet('set-1', 185, 8).then(() => 'saved', () => 'failed');
    await vi.advanceTimersByTimeAsync(5_500);
    expect(await result).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(useAppStore.getState().currentWorkout?.sets[0]).toEqual(firstSet);
  });

  it.each([400, 401, 403, 406])`);
  box.replace(FLOW_TEST, `  it('fails both automatic save attempts without mutation, then Retry saves the same row', async () => {
    client = createMockClient({ setSaveFailures: 2 });`, `  it('fails every automatic save attempt without mutation, then Retry saves the same row', async () => {
    client = createMockClient({ setSaveFailures: 4 });`);
  box.replace(STORE_TEST, '    // One retry with the same payload, then the session stays open.\n    expect(workoutsChain.abortSignal).toHaveBeenCalledTimes(2);',
    '    // Three more tries with the same payload, then the session stays open.\n    expect(workoutsChain.abortSignal).toHaveBeenCalledTimes(4);');
}

/** The food photo on the owner's own Mac says sooner that the Mac is off. */
export function sayTheMacIsOff(box) {
  box.replace(WORKER, 'message = "Can\'t reach the food-analysis worker. Make sure it\'s running and check the URL in Settings."',
    'message = "Can\'t reach your Mac. Check that it is awake, and its address in Settings."');
  box.replace(WORKER_TEST, "rejects.toThrow(/Can't reach the food-analysis worker/)", "rejects.toThrow(/Can't reach your Mac/)");
  box.commit('fix(patientFetch): reword WorkerUnreachableError default message', '2026-12-23T21:40:00-08:00');

  box.replace(WORKER, 'const retryDelayMs = input.retryDelayMs ?? 2_000;', 'const retryDelayMs = input.retryDelayMs ?? 1_000;');
  box.replace(WORKER, 'const unreachableAfterMs = input.unreachableAfterMs ?? 15_000;', 'const unreachableAfterMs = input.unreachableAfterMs ?? 5_000;');
  box.replace(WORKER_TEST, 'await vi.advanceTimersByTimeAsync(20_000);', 'await vi.advanceTimersByTimeAsync(7_000);');
  box.replace(WORKER_TEST, '// about one attempt per 2 s retry until the 15 s window: a handful, not ~450', '// about one attempt per 1 s retry until the 5 s window: a handful, not ~900');
  box.commit('perf(patientFetch): lower unreachableAfterMs 15s -> 5s, retryDelayMs 2s -> 1s', '2026-12-23T21:58:00-08:00');
}
