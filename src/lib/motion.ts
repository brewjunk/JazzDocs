import { cubicOut, quintOut } from "svelte/easing";
import type { TransitionConfig } from "svelte/transition";

export const MOTION_DURATION = {
  menu: 140,
  backdrop: 150,
  floating: 150,
  modal: 165,
  strip: 165,
  sheet: 175,
  drawer: 180,
} as const;

export function prefersReducedMotion(): boolean {
  if (
    typeof navigator !== "undefined" &&
    navigator.userAgent.toLowerCase().includes("jsdom")
  ) {
    return true;
  }
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
  ) {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  return false;
}

export function modalBackdrop(
  _node: Element,
  params?: { duration?: number },
): TransitionConfig {
  if (prefersReducedMotion()) {
    return { duration: 0 };
  }
  return {
    duration: params?.duration ?? MOTION_DURATION.backdrop,
    easing: cubicOut,
    css: (t) => `opacity: ${t};`,
  };
}

export function modalPop(
  _node: Element,
  params?: { duration?: number; start?: number; y?: number },
): TransitionConfig {
  if (prefersReducedMotion()) {
    return { duration: 0 };
  }
  const start = params?.start ?? 0.97;
  const y = params?.y ?? 6;
  return {
    duration: params?.duration ?? MOTION_DURATION.modal,
    easing: quintOut,
    css: (t, u) =>
      `opacity: ${t}; transform: translateY(${u * y}px) scale(${start + (1 - start) * t});`,
  };
}

export function sheetDrop(
  _node: Element,
  params?: { duration?: number; y?: number },
): TransitionConfig {
  if (prefersReducedMotion()) {
    return { duration: 0 };
  }
  const y = params?.y ?? -14;
  return {
    duration: params?.duration ?? MOTION_DURATION.sheet,
    easing: quintOut,
    css: (t, u) =>
      `opacity: ${t}; transform: translateY(${u * y}px) scale(${0.985 + 0.015 * t});`,
  };
}

export function menuPop(
  _node: Element,
  params?: { duration?: number },
): TransitionConfig {
  if (prefersReducedMotion()) {
    return { duration: 0 };
  }
  return {
    duration: params?.duration ?? MOTION_DURATION.menu,
    easing: cubicOut,
    css: (t, u) =>
      `transform-origin: top left; opacity: ${t}; transform: translateY(${u * -4}px) scale(${0.97 + 0.03 * t});`,
  };
}

export function floatingPop(
  _node: Element,
  params?: { duration?: number; y?: number },
): TransitionConfig {
  if (prefersReducedMotion()) {
    return { duration: 0 };
  }
  const y = params?.y ?? -6;
  return {
    duration: params?.duration ?? MOTION_DURATION.floating,
    easing: quintOut,
    css: (t, u) =>
      `opacity: ${t}; transform: translateY(${u * y}px) scale(${0.96 + 0.04 * t});`,
  };
}

export function stripSlide(
  node: Element,
  params?: { duration?: number },
): TransitionConfig {
  if (prefersReducedMotion()) {
    return { duration: 0 };
  }
  const height = node.getBoundingClientRect().height || 40;
  return {
    duration: params?.duration ?? MOTION_DURATION.strip,
    easing: cubicOut,
    css: (t, u) =>
      `overflow: hidden; max-height: ${t * height}px; opacity: ${Math.min(1, t * 1.35)}; transform: translateY(${u * -4}px);`,
  };
}

export function drawerSlide(
  node: Element,
  params?: { side?: "left" | "right"; duration?: number },
): TransitionConfig {
  if (prefersReducedMotion()) {
    return { duration: 0 };
  }
  const side = params?.side ?? "left";
  const measured =
    node.getBoundingClientRect().width ||
    Number.parseFloat(getComputedStyle(node).width) ||
    260;
  const shift = side === "left" ? -10 : 10;
  return {
    duration: params?.duration ?? MOTION_DURATION.drawer,
    easing: cubicOut,
    css: (t, u) =>
      `width: ${t * measured}px; min-width: 0; overflow: hidden; opacity: ${Math.min(1, t * 1.4)}; transform: translateX(${u * shift}px);`,
  };
}
