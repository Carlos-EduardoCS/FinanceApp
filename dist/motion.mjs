export const SUMMARY_LOADER_DURATION = 2500;
const lessMotion = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** Each screen group owns its animations; the latest navigation wins. */
export function createTransitionController() {
  let version = 0;
  let active = false;
  const animations = new Set();
  const locked = new Map();
  function release() {
    for (const animation of animations) animation.cancel();
    animations.clear();
    for (const [element, original] of locked) element.inert = original;
    locked.clear();
    active = false;
  }
  function lock(element) {
    if (!element || locked.has(element)) return;
    locked.set(element, element.inert);
    element.inert = true;
  }
  function animate(element, frames, duration, delay = 0) {
    if (!element?.animate || lessMotion()) return Promise.resolve();
    const animation = element.animate(frames, {
      duration,
      delay,
      easing: "cubic-bezier(.2,.75,.2,1)",
      fill: "both",
    });
    animations.add(animation);
    return animation.finished.catch(() => {});
  }
  return {
    get active() {
      return active;
    },
    cancel() {
      version += 1;
      release();
    },
    async run(outgoing, commit, incoming, { direction = 1, enterSelector = null } = {}) {
      this.cancel();
      const current = version;
      active = true;
      lock(outgoing);
      try {
        await animate(
          outgoing,
          [
            { opacity: 1, transform: "translateY(0)" },
            { opacity: 0, transform: `translateY(${-6 * direction}px)` },
          ],
          140,
        );
        if (current !== version) return false;
        commit();
        const target = incoming();
        lock(target);
        const items = enterSelector ? [...(target?.querySelectorAll?.(enterSelector) ?? [])] : [];
        if (items.length) {
          await Promise.all(items.map((item, index) => animate(item, [
            { opacity: 0, transform: "translateY(8px)" },
            { opacity: 1, transform: "translateY(0)" },
          ], 500, index * 45)));
        } else {
          await animate(
            target,
            [
              { opacity: 0, transform: `translateY(${12 * direction}px)` },
              { opacity: 1, transform: "translateY(0)" },
            ],
            280,
          );
        }
        return current === version;
      } finally {
        if (current === version) release();
      }
    },
  };
}

/** Start when the loader becomes visible; appearance preferences preserve its duration. */
export function waitForSummaryLoader() {
  return new Promise((resolve) => setTimeout(resolve, SUMMARY_LOADER_DURATION));
}
