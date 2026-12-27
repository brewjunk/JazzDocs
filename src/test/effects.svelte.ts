import { afterEach } from "vitest";

const running: Array<() => void> = [];

afterEach(() => {
  for (const stop of running.splice(0)) stop();
});

/** Creates modules that have effects outside a component. The effects stop after the test. */
export function withEffects<T>(create: () => T): T {
  let created!: T;
  running.push(
    $effect.root(() => {
      created = create();
    }),
  );
  return created;
}
