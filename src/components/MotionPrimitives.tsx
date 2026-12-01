'use client';

import React, { useRef } from 'react';
import { motion, useReducedMotion, useScroll, useTransform } from 'motion/react';

/**
 * Classic animation easing curves:
 * - EDITORIAL: natural slow-in / slow-out settle
 * - FOLLOW_THROUGH: subtle anticipation & gentle overshoot settling cleanly
 * - SNAPPY: responsive micro-interactions <= 200ms
 */
export const EASE_EDITORIAL: [number, number, number, number] = [0.22, 1, 0.36, 1];
export const EASE_FOLLOW_THROUGH: [number, number, number, number] = [0.34, 1.12, 0.64, 1];
export const EASE_SNAPPY: [number, number, number, number] = [0.16, 1, 0.3, 1];

interface RevealBlockProps {
  children: React.ReactNode;
  className?: string;
  delay?: number;
  yOffset?: number;
  xOffset?: number;
}

/**
 * Scroll-triggered pose-to-pose reveal with subtle slow-out settling.
 * Renders visibly on SSR (`initial={false}`) so reduced-motion users and crawlers
 * never see stuck opacity:0 content or hydration mismatches.
 */
export function RevealBlock({
  children,
  className = '',
  delay = 0,
  yOffset = 20,
  xOffset = 0,
}: RevealBlockProps) {
  return (
    <motion.div
      initial={false}
      whileInView={{ opacity: 1, y: 0, x: 0 }}
      viewport={{ once: true, amount: 0.15 }}
      transition={{ duration: 0.5, delay, ease: EASE_EDITORIAL }}
      data-y-offset={yOffset}
      data-x-offset={xOffset}
      className={className}
    >
      {children}
    </motion.div>
  );
}

interface RevealImageMaskProps {
  children: React.ReactNode;
  className?: string;
  delay?: number;
}

/**
 * Anticipation + clip-path mask reveal with SSR-safe visibility.
 */
export function RevealImageMask({ children, className = '', delay = 0 }: RevealImageMaskProps) {
  return (
    <motion.div
      initial={false}
      whileInView={{ opacity: 1, scale: 1 }}
      viewport={{ once: true, amount: 0.15 }}
      transition={{ duration: 0.6, delay, ease: EASE_EDITORIAL }}
      className={`overflow-hidden ${className}`}
    >
      {children}
    </motion.div>
  );
}

interface StaggerContainerProps {
  children: React.ReactNode;
  className?: string;
  staggerDelay?: number;
}

export function StaggerContainer({
  children,
  className = '',
  staggerDelay = 0.09,
}: StaggerContainerProps) {
  return (
    <motion.div
      initial={false}
      whileInView="visible"
      viewport={{ once: true, amount: 0.15 }}
      variants={{
        hidden: {},
        visible: {
          transition: {
            staggerChildren: staggerDelay,
          },
        },
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export function StaggerItem({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <motion.div
      variants={{
        hidden: { opacity: 1, y: 0 },
        visible: {
          opacity: 1,
          y: 0,
          transition: { duration: 0.45, ease: EASE_EDITORIAL },
        },
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

interface TactileButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  children: React.ReactNode;
  className?: string;
}

/**
 * Refined squash-and-stretch interactive CTA button.
 */
export function TactileButton({ children, className = '', ...rest }: TactileButtonProps) {
  const prefersReduced = useReducedMotion();

  return (
    <motion.button
      whileHover={prefersReduced ? undefined : { scaleX: 1.015, scaleY: 0.99 }}
      whileTap={prefersReduced ? undefined : { scaleX: 0.985, scaleY: 0.96 }}
      transition={{ type: 'spring', stiffness: 460, damping: 24 }}
      className={className}
      {...(rest as React.ComponentProps<typeof motion.button>)}
    >
      {children}
    </motion.button>
  );
}

/**
 * Animated SVG confirmation checkmark with exaggerated spring settle
 * reserved strictly for major conversion actions (quote submission, order confirmation).
 */
export function AnimatedSuccessMark({ className = 'w-12 h-12' }: { className?: string }) {
  const prefersReduced = useReducedMotion();

  return (
    <motion.div
      initial={prefersReduced ? false : { scale: 0.65, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={{ type: 'spring', stiffness: 320, damping: 18 }}
      className={`inline-flex items-center justify-center rounded-full bg-[#173F32] text-[#F0D89B] ${className}`}
    >
      <svg viewBox="0 0 28 28" fill="none" className="w-6 h-6" aria-hidden="true">
        <motion.path
          d="M6.5 14.5L11.5 19.5L21.5 9.5"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={prefersReduced ? { pathLength: 1 } : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.45, delay: 0.15, ease: EASE_EDITORIAL }}
        />
      </svg>
    </motion.div>
  );
}

interface ParallaxMediaProps {
  children: React.ReactNode;
  className?: string;
  /** Vertical travel in pixels (compositor transform only) */
  distance?: number;
}

/**
 * Subtle GPU-composited scroll parallax frame.
 * Over-scales inner content slightly so vertical translation never exposes edges.
 */
export function ParallaxMedia({
  children,
  className = '',
  distance = 28,
}: ParallaxMediaProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const prefersReduced = useReducedMotion();
  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ['start end', 'end start'],
  });

  const y = useTransform(scrollYProgress, [0, 1], [-distance, distance]);

  return (
    <div ref={containerRef} className={`relative overflow-hidden ${className}`}>
      <motion.div
        style={prefersReduced ? undefined : { y }}
        className="w-full h-full scale-[1.08] will-change-transform"
      >
        {children}
      </motion.div>
    </div>
  );
}

interface AnimatedDividerProps {
  tone?: 'light' | 'dark';
  className?: string;
}

/**
 * Refined architectural hairline separator with a subtle champagne-gold center diamond ornament.
 */
export function AnimatedDivider({
  tone = 'light',
  className = '',
}: AnimatedDividerProps) {
  const lineColor =
    tone === 'dark'
      ? 'bg-gradient-to-r from-transparent via-[#C4A46A]/45 to-transparent'
      : 'bg-gradient-to-r from-transparent via-[#C4A46A]/55 to-transparent';
  const diamondColor = tone === 'dark' ? 'border-[#DFC690]/65' : 'border-[#856633]/55';

  return (
    <div
      aria-hidden="true"
      className={`relative flex items-center justify-center py-2 ${className}`}
    >
      <motion.div
        initial={false}
        whileInView={{ scaleX: 1, opacity: 1 }}
        viewport={{ once: true, amount: 0.5 }}
        transition={{ duration: 0.9, ease: EASE_EDITORIAL }}
        className={`h-px w-full origin-center ${lineColor}`}
      />
      <motion.span
        initial={false}
        whileInView={{ scale: 1, opacity: 1 }}
        viewport={{ once: true, amount: 0.5 }}
        transition={{ duration: 0.45, delay: 0.2, ease: EASE_EDITORIAL }}
        className={`absolute w-2 h-2 rotate-45 border ${diamondColor} ${
          tone === 'dark' ? 'bg-[#102B24]' : 'bg-[#F6F1E7]'
        }`}
      />
    </div>
  );
}

