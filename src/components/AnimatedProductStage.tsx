'use client';

import { useEffect, useRef } from 'react';
import { useReducedMotion } from 'motion/react';
import { CategorySlug } from '../types/store';
import { ResilientImage } from './ResilientImage';

interface LivingCategoryVisualProps {
  category: CategorySlug;
  src: string;
  alt: string;
  fallbackLabel?: string;
  loading?: 'eager' | 'lazy';
  className?: string;
  imageClassName?: string;
  /** Controls intensity of the kinetic living canvas layer */
  intensity?: 'hero' | 'showcase';
}

interface BowlGrainParticle {
  t: number;
  speed: number;
  startX: number;
  startY: number;
  ctrlX: number;
  ctrlY: number;
  endX: number;
  endY: number;
  len: number;
  width: number;
  angleOffset: number;
  alpha: number;
}

interface FallingHoneyDrop {
  t: number;
  speed: number;
  radius: number;
  stretch: number;
  alpha: number;
}

interface HoneyJarBubble {
  nx: number;
  ny: number;
  vy: number;
  r: number;
  phase: number;
  alpha: number;
}

interface SpiceSprinkleGrain {
  t: number;
  speed: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  r: number;
  color: string;
  highlight: string;
  alpha: number;
  driftPhase: number;
}

interface SpiceAromaWisp {
  t: number;
  speed: number;
  baseX: number;
  baseY: number;
  swayAmp: number;
  r: number;
  color: string;
  alpha: number;
  phase: number;
}

interface BrassGlint {
  nx: number;
  ny: number;
  size: number;
  phase: number;
  speed: number;
  peakAlpha: number;
}

/**
 * Maps a normalized coordinate (nx, ny) on a 4:3 source photograph to exact
 * pixel coordinates inside an `object-cover` container of arbitrary aspect ratio.
 */
function mapCoverPoint(
  nx: number,
  ny: number,
  containerW: number,
  containerH: number,
  photoAspect = 4 / 3,
): { x: number; y: number } {
  const containerAspect = containerW / Math.max(1, containerH);
  let drawW = containerW;
  let drawH = containerH;
  let offsetX = 0;
  let offsetY = 0;

  if (containerAspect > photoAspect) {
    drawW = containerW;
    drawH = containerW / photoAspect;
    offsetY = (containerH - drawH) * 0.5;
  } else {
    drawH = containerH;
    drawW = containerH * photoAspect;
    offsetX = (containerW - drawW) * 0.5;
  }

  return {
    x: offsetX + nx * drawW,
    y: offsetY + ny * drawH,
  };
}

/**
 * LivingCategoryVisual pairs authentic high-resolution photography with
 * physically grounded, category-specific real-time animations:
 * - rice: parabolic cascading Basmati grains pouring from the jute sack mouth
 *         exclusively into the black stoneware bowl.
 * - honey: continuous flowing golden-amber honey stream with descending glossy
 *          teardrop beads, expanding jar-surface ripples, and rising jar bubbles.
 * - spices-masala: fine golden turmeric & crimson chilli powder sprinkling softly
 *                  onto the spice bowls paired with rising warm aromatic spice wisps.
 * - brass-utensils: dual-band metallic specular light sweep, traveling rim sheen,
 *                   and hammered-brass optical micro-glints.
 */
export function LivingCategoryVisual({
  category,
  src,
  alt,
  fallbackLabel,
  loading = 'lazy',
  className = '',
  imageClassName = '',
  intensity = 'showcase',
}: LivingCategoryVisualProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const prefersReduced = useReducedMotion();

  useEffect(() => {
    if (prefersReduced) return;

    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let isVisible = true;
    let width = 0;
    let height = 0;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const io = new IntersectionObserver(
      (entries) => {
        isVisible = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.05 },
    );
    io.observe(container);

    // =========================================================================
    // 1. RICE: Parabolic stream strictly from jute sack mouth -> stoneware bowl
    // =========================================================================
    const spawnRiceGrain = (initialT?: number): BowlGrainParticle => {
      const startX = 0.425 + Math.random() * 0.075;
      const startY = 0.28 + Math.random() * 0.085;
      const endX = 0.44 + Math.random() * 0.145;
      const endY = 0.575 + Math.random() * 0.055;
      const ctrlX = (startX + endX) * 0.5 + (Math.random() - 0.3) * 0.032;
      const ctrlY = startY + (endY - startY) * 0.36;

      return {
        t: initialT ?? Math.random() * 0.1,
        speed: 0.0085 + Math.random() * 0.0075,
        startX,
        startY,
        ctrlX,
        ctrlY,
        endX,
        endY,
        len: 5.0 + Math.random() * 3.6,
        width: 1.3 + Math.random() * 0.6,
        angleOffset: (Math.random() - 0.5) * 0.55,
        alpha: 0.5 + Math.random() * 0.36,
      };
    };

    const riceCount = intensity === 'hero' ? 32 : 24;
    const riceGrains: BowlGrainParticle[] = Array.from({ length: riceCount }, (_, i) =>
      spawnRiceGrain(i / riceCount),
    );

    // =========================================================================
    // 2. HONEY: Viscous falling teardrop beads + flowing stream + jar bubbles
    // =========================================================================
    const honeyDrops: FallingHoneyDrop[] = [
      { t: 0.0, speed: 0.0072, radius: 3.8, stretch: 1.95, alpha: 0.96 },
      { t: 0.2, speed: 0.0068, radius: 3.2, stretch: 1.8, alpha: 0.9 },
      { t: 0.42, speed: 0.0075, radius: 4.1, stretch: 2.05, alpha: 0.95 },
      { t: 0.64, speed: 0.0065, radius: 3.0, stretch: 1.75, alpha: 0.88 },
      { t: 0.84, speed: 0.007, radius: 3.5, stretch: 1.9, alpha: 0.92 },
    ];

    const honeyBubbles: HoneyJarBubble[] = Array.from({ length: 12 }, () => ({
      nx: 0.295 + Math.random() * 0.2,
      ny: 0.68 + Math.random() * 0.21,
      vy: 0.00045 + Math.random() * 0.00055,
      r: 1.1 + Math.random() * 1.6,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.32 + Math.random() * 0.38,
    }));

    // =========================================================================
    // 3. SPICES & MASALA: Falling turmeric & crimson chilli powder + rising aroma
    // =========================================================================
    const spawnSpiceGrain = (initialT?: number): SpiceSprinkleGrain => {
      // Alternate between golden turmeric bowl (0.48, 0.48) and crimson chilli bowl (0.68, 0.435)
      const isTurmeric = Math.random() < 0.56;
      const targetCenterX = isTurmeric ? 0.48 : 0.68;
      const targetCenterY = isTurmeric ? 0.485 : 0.435;
      const spreadX = isTurmeric ? 0.068 : 0.058;

      const endX = targetCenterX + (Math.random() - 0.5) * spreadX * 2;
      const endY = targetCenterY + (Math.random() - 0.5) * 0.04;
      const startX = endX + (Math.random() - 0.5) * 0.035;
      const startY = Math.max(0.06, endY - (0.28 + Math.random() * 0.16));

      return {
        t: initialT ?? Math.random() * 0.12,
        speed: 0.0052 + Math.random() * 0.0055,
        startX,
        startY,
        endX,
        endY,
        r: 1.25 + Math.random() * 1.55,
        color: isTurmeric ? 'rgba(246, 178, 32,' : 'rgba(222, 64, 34,',
        highlight: isTurmeric ? 'rgba(255, 224, 112,' : 'rgba(255, 134, 86,',
        alpha: 0.62 + Math.random() * 0.32,
        driftPhase: Math.random() * Math.PI * 2,
      };
    };

    const spiceGrainCount = intensity === 'hero' ? 38 : 28;
    const spiceGrains: SpiceSprinkleGrain[] = Array.from({ length: spiceGrainCount }, (_, i) =>
      spawnSpiceGrain(i / spiceGrainCount),
    );

    const aromaOrigins = [
      { x: 0.48, y: 0.47, color: 'rgba(248, 194, 72,' },  // Turmeric golden aroma
      { x: 0.68, y: 0.42, color: 'rgba(232, 96, 56,' },   // Kashmiri chilli warm aroma
      { x: 0.375, y: 0.39, color: 'rgba(202, 214, 144,' }, // Green cardamom herbal aroma
      { x: 0.55, y: 0.34, color: 'rgba(228, 198, 138,' }, // Whole spices warm aroma
    ];

    const spawnAromaWisp = (initialT?: number): SpiceAromaWisp => {
      const origin = aromaOrigins[Math.floor(Math.random() * aromaOrigins.length)];
      return {
        t: initialT ?? Math.random() * 0.15,
        speed: 0.003 + Math.random() * 0.0028,
        baseX: origin.x + (Math.random() - 0.5) * 0.05,
        baseY: origin.y,
        swayAmp: 0.018 + Math.random() * 0.025,
        r: 2.2 + Math.random() * 3.8,
        color: origin.color,
        alpha: 0.32 + Math.random() * 0.3,
        phase: Math.random() * Math.PI * 2,
      };
    };

    const spiceAromaCount = intensity === 'hero' ? 24 : 18;
    const spiceWisps: SpiceAromaWisp[] = Array.from({ length: spiceAromaCount }, (_, i) =>
      spawnAromaWisp(i / spiceAromaCount),
    );

    // =========================================================================
    // 4. BRASS UTENSILS: Hammered-brass optical micro-glints + rim sheen
    // =========================================================================
    const brassGlints: BrassGlint[] = [
      { nx: 0.21, ny: 0.36, size: 7.5, phase: 0.4, speed: 1.15, peakAlpha: 0.72 },
      { nx: 0.185, ny: 0.54, size: 9.5, phase: 1.8, speed: 0.92, peakAlpha: 0.82 },
      { nx: 0.35, ny: 0.41, size: 6.0, phase: 3.1, speed: 1.25, peakAlpha: 0.65 },
      { nx: 0.41, ny: 0.35, size: 7.5, phase: 2.4, speed: 1.05, peakAlpha: 0.76 },
      { nx: 0.445, ny: 0.555, size: 10.5, phase: 0.9, speed: 0.88, peakAlpha: 0.85 },
      { nx: 0.505, ny: 0.615, size: 8.5, phase: 4.1, speed: 1.12, peakAlpha: 0.78 },
      { nx: 0.635, ny: 0.565, size: 6.5, phase: 5.0, speed: 1.0, peakAlpha: 0.62 },
      { nx: 0.875, ny: 0.425, size: 8.5, phase: 1.3, speed: 1.08, peakAlpha: 0.82 },
      { nx: 0.845, ny: 0.62, size: 10.0, phase: 3.6, speed: 0.95, peakAlpha: 0.86 },
      { nx: 0.77, ny: 0.53, size: 6.8, phase: 2.8, speed: 1.18, peakAlpha: 0.68 },
    ];

    let tick = 0;

    const render = () => {
      rafId = requestAnimationFrame(render);
      if (!isVisible || width <= 1 || height <= 1) return;

      tick += 0.016;
      ctx.clearRect(0, 0, width, height);

      if (category === 'rice') {
        for (let i = 0; i < riceGrains.length; i++) {
          const g = riceGrains[i];
          g.t += g.speed * (0.72 + g.t * 0.75);
          if (g.t >= 1) {
            riceGrains[i] = spawnRiceGrain(0);
            continue;
          }

          const u = 1 - g.t;
          const nx = u * u * g.startX + 2 * u * g.t * g.ctrlX + g.t * g.t * g.endX;
          const ny = u * u * g.startY + 2 * u * g.t * g.ctrlY + g.t * g.t * g.endY;

          const dnx = 2 * u * (g.ctrlX - g.startX) + 2 * g.t * (g.endX - g.ctrlX);
          const dny = 2 * u * (g.ctrlY - g.startY) + 2 * g.t * (g.endY - g.ctrlY);
          const streamAngle = Math.atan2(dny, dnx) - Math.PI * 0.5;

          const pos = mapCoverPoint(nx, ny, width, height);
          const fadeIn = Math.min(1, g.t / 0.14);
          const fadeOut = Math.min(1, (1 - g.t) / 0.16);
          const a = g.alpha * fadeIn * fadeOut;

          ctx.save();
          ctx.translate(pos.x, pos.y);
          ctx.rotate(streamAngle + g.angleOffset + Math.sin(tick * 2 + i) * 0.08);
          ctx.fillStyle = `rgba(252, 246, 232, ${a.toFixed(3)})`;
          ctx.beginPath();
          ctx.ellipse(0, 0, g.width, g.len * 0.5, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = `rgba(255, 255, 250, ${(a * 0.55).toFixed(3)})`;
          ctx.beginPath();
          ctx.ellipse(-g.width * 0.22, -g.len * 0.1, g.width * 0.35, g.len * 0.25, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      } else if (category === 'honey') {
        const topPt = mapCoverPoint(0.398, 0.272, width, height);
        const midPt1 = mapCoverPoint(0.398, 0.415, width, height);
        const midPt2 = mapCoverPoint(0.396, 0.54, width, height);
        const poolPt = mapCoverPoint(0.398, 0.642, width, height);

        const sway1 = Math.sin(tick * 2.4) * 1.9;
        const sway2 = Math.cos(tick * 1.9 + 0.9) * 2.2;

        // 1. Warm outer backlit honey stream aura
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = 'rgba(248, 190, 56, 0.34)';
        ctx.lineWidth = Math.max(7.5, width * 0.026);
        ctx.beginPath();
        ctx.moveTo(topPt.x, topPt.y);
        ctx.bezierCurveTo(midPt1.x + sway1, midPt1.y, midPt2.x + sway2, midPt2.y, poolPt.x, poolPt.y);
        ctx.stroke();

        // 2. Rich translucent amber falling ribbon
        const streamGrad = ctx.createLinearGradient(topPt.x, topPt.y, poolPt.x, poolPt.y);
        streamGrad.addColorStop(0, 'rgba(255, 232, 148, 0.9)');
        streamGrad.addColorStop(0.35, 'rgba(248, 184, 46, 0.92)');
        streamGrad.addColorStop(0.75, 'rgba(224, 138, 22, 0.88)');
        streamGrad.addColorStop(1, 'rgba(255, 214, 96, 0.94)');

        ctx.strokeStyle = streamGrad;
        ctx.lineWidth = Math.max(3.2, width * 0.011);
        ctx.beginPath();
        ctx.moveTo(topPt.x, topPt.y);
        ctx.bezierCurveTo(midPt1.x + sway1, midPt1.y, midPt2.x + sway2, midPt2.y, poolPt.x, poolPt.y);
        ctx.stroke();

        // 3. Dual cascading specular light pulses traveling smoothly downward along the honey stream
        for (let pIdx = 0; pIdx < 2; pIdx++) {
          const shift = (tick * 0.72 + pIdx * 0.5) % 1;
          const s0 = Math.max(0, shift - 0.14);
          const s1 = shift;
          const s2 = Math.min(1, shift + 0.14);
          const hlGrad = ctx.createLinearGradient(topPt.x, topPt.y, poolPt.x, poolPt.y);
          hlGrad.addColorStop(0, 'rgba(255, 250, 220, 0)');
          hlGrad.addColorStop(s0, 'rgba(255, 250, 220, 0)');
          hlGrad.addColorStop(s1, 'rgba(255, 252, 230, 0.98)');
          hlGrad.addColorStop(s2, 'rgba(255, 250, 220, 0)');
          hlGrad.addColorStop(1, 'rgba(255, 250, 220, 0)');

          ctx.strokeStyle = hlGrad;
          ctx.lineWidth = Math.max(1.8, width * 0.0055);
          ctx.beginPath();
          ctx.moveTo(topPt.x - 0.6, topPt.y);
          ctx.bezierCurveTo(
            midPt1.x + sway1 - 0.6,
            midPt1.y,
            midPt2.x + sway2 - 0.6,
            midPt2.y,
            poolPt.x - 0.5,
            poolPt.y,
          );
          ctx.stroke();
        }
        ctx.restore();

        // 4. Glossy viscous teardrop honey drops sliding unmistakably down into the jar
        for (const drop of honeyDrops) {
          drop.t += drop.speed * (0.75 + drop.t * 0.75);
          if (drop.t >= 1) {
            drop.t = 0;
          }

          const bt = drop.t;
          const bu = 1 - bt;
          const bx =
            bu * bu * bu * topPt.x +
            3 * bu * bu * bt * (midPt1.x + sway1) +
            3 * bu * bt * bt * (midPt2.x + sway2) +
            bt * bt * bt * poolPt.x;
          const by =
            bu * bu * bu * topPt.y +
            3 * bu * bu * bt * midPt1.y +
            3 * bu * bt * bt * midPt2.y +
            bt * bt * bt * poolPt.y;

          const fadeIn = Math.min(1, bt / 0.1);
          const fadeOut = Math.min(1, (1 - bt) / 0.1);
          const a = drop.alpha * fadeIn * fadeOut;

          ctx.save();
          ctx.translate(bx, by);

          // Teardrop silhouette
          const rx = drop.radius;
          const ry = drop.radius * drop.stretch;
          const dropGrad = ctx.createRadialGradient(-rx * 0.25, ry * 0.15, 0.4, 0, 0, ry * 1.15);
          dropGrad.addColorStop(0, `rgba(255, 250, 214, ${a.toFixed(3)})`);
          dropGrad.addColorStop(0.45, `rgba(248, 186, 46, ${(a * 0.94).toFixed(3)})`);
          dropGrad.addColorStop(1, `rgba(202, 118, 14, ${(a * 0.82).toFixed(3)})`);

          ctx.fillStyle = dropGrad;
          ctx.beginPath();
          ctx.moveTo(0, -ry);
          ctx.bezierCurveTo(rx * 0.95, -ry * 0.2, rx * 1.15, ry * 0.55, 0, ry * 0.85);
          ctx.bezierCurveTo(-rx * 1.15, ry * 0.55, -rx * 0.95, -ry * 0.2, 0, -ry);
          ctx.fill();

          // Crisp sunlit glint dot on the falling drop
          ctx.fillStyle = `rgba(255, 254, 240, ${(a * 0.95).toFixed(3)})`;
          ctx.beginPath();
          ctx.ellipse(-rx * 0.26, ry * 0.15, rx * 0.26, ry * 0.18, -0.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        // 5. Expanding concentric amber ripples where honey pools in the jar
        for (let rIdx = 0; rIdx < 3; rIdx++) {
          const cycle = (tick * 0.55 + rIdx * 0.333) % 1;
          const rx = 5 + cycle * Math.max(18, width * 0.068);
          const ry = rx * 0.27;
          const rippleAlpha = Math.sin(cycle * Math.PI) * 0.76;

          ctx.save();
          ctx.strokeStyle = `rgba(255, 232, 152, ${rippleAlpha.toFixed(3)})`;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.ellipse(poolPt.x, poolPt.y + 1, rx, ry, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        // 6. Subtle golden micro-bubbles rising slowly inside the jar of honey
        for (const b of honeyBubbles) {
          b.ny -= b.vy;
          if (b.ny < 0.665) {
            b.ny = 0.88 + Math.random() * 0.03;
            b.nx = 0.295 + Math.random() * 0.2;
          }
          const bPos = mapCoverPoint(
            b.nx + Math.sin(tick * 1.4 + b.phase) * 0.004,
            b.ny,
            width,
            height,
          );
          const edgeFade =
            Math.min(1, (b.ny - 0.665) / 0.05) * Math.min(1, (0.91 - b.ny) / 0.05);

          ctx.save();
          ctx.fillStyle = `rgba(255, 236, 168, ${(b.alpha * edgeFade).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(bPos.x, bPos.y, b.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      } else if (category === 'spices-masala') {
        // 1. Soft rising warm aromatic spice wisps ascending from the bowls into the dark background
        for (let i = 0; i < spiceWisps.length; i++) {
          const w = spiceWisps[i];
          w.t += w.speed;
          if (w.t >= 1) {
            spiceWisps[i] = spawnAromaWisp(0);
            continue;
          }

          const nx = w.baseX + Math.sin(tick * 1.3 + w.phase + w.t * 4.5) * w.swayAmp * (0.4 + w.t);
          const ny = w.baseY - w.t * 0.34;
          const pos = mapCoverPoint(nx, ny, width, height);

          const fadeIn = Math.min(1, w.t / 0.2);
          const fadeOut = Math.min(1, (1 - w.t) / 0.35);
          const a = w.alpha * fadeIn * fadeOut;
          const radius = w.r * (0.8 + w.t * 1.65);

          const grad = ctx.createRadialGradient(pos.x, pos.y, 0.2, pos.x, pos.y, radius * 2.4);
          grad.addColorStop(0, `${w.color} ${(a * 0.9).toFixed(3)})`);
          grad.addColorStop(0.55, `${w.color} ${(a * 0.36).toFixed(3)})`);
          grad.addColorStop(1, `${w.color} 0)`);

          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, radius * 2.4, 0, Math.PI * 2);
          ctx.fill();
        }

        // 2. Fine golden turmeric & Kashmiri red chilli masala powder sprinkling onto the bowls
        for (let i = 0; i < spiceGrains.length; i++) {
          const s = spiceGrains[i];
          s.t += s.speed * (0.75 + s.t * 0.7);
          if (s.t >= 1) {
            spiceGrains[i] = spawnSpiceGrain(0);
            continue;
          }

          const nx =
            s.startX +
            (s.endX - s.startX) * s.t +
            Math.sin(tick * 2.2 + s.driftPhase + s.t * 5) * 0.008 * (1 - s.t * 0.5);
          const ny = s.startY + (s.endY - s.startY) * (s.t * s.t * 0.45 + s.t * 0.55);
          const pos = mapCoverPoint(nx, ny, width, height);

          const fadeIn = Math.min(1, s.t / 0.16);
          const fadeOut = Math.min(1, (1 - s.t) / 0.14);
          const a = s.alpha * fadeIn * fadeOut;

          ctx.save();
          // Warm glowing grain body
          ctx.fillStyle = `${s.color} ${a.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, s.r, 0, Math.PI * 2);
          ctx.fill();

          // Bright spice highlight speck
          ctx.fillStyle = `${s.highlight} ${(a * 0.85).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(pos.x - s.r * 0.22, pos.y - s.r * 0.22, s.r * 0.48, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        // 3. Soft warm glint on the hammered brass masala spoon resting in the foreground
        const spoonPulse = Math.pow(Math.max(0, Math.sin(tick * 1.25 + 0.7)), 3.2);
        if (spoonPulse > 0.04) {
          const spPt = mapCoverPoint(0.585, 0.625, width, height);
          const arm = 6.5 * (0.65 + spoonPulse * 0.6);
          ctx.save();
          ctx.translate(spPt.x, spPt.y);
          const halo = ctx.createRadialGradient(0, 0, 0.5, 0, 0, arm * 1.5);
          halo.addColorStop(0, `rgba(255, 240, 192, ${(spoonPulse * 0.75).toFixed(3)})`);
          halo.addColorStop(1, 'rgba(240, 184, 72, 0)');
          ctx.fillStyle = halo;
          ctx.beginPath();
          ctx.arc(0, 0, arm * 1.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      } else if (category === 'copper-brass' || category === 'gate-hardware') {
        for (const glint of brassGlints) {
          const wave = Math.sin(tick * glint.speed + glint.phase);
          const spark = Math.pow(Math.max(0, wave), 4.2);
          if (spark < 0.03) continue;

          const pt = mapCoverPoint(glint.nx, glint.ny, width, height);
          const a = spark * glint.peakAlpha;
          const arm = glint.size * (0.65 + spark * 0.65);

          ctx.save();
          ctx.translate(pt.x, pt.y);

          const halo = ctx.createRadialGradient(0, 0, 0.5, 0, 0, arm * 1.45);
          halo.addColorStop(0, `rgba(255, 245, 212, ${(a * 0.85).toFixed(3)})`);
          halo.addColorStop(0.42, `rgba(235, 192, 108, ${(a * 0.36).toFixed(3)})`);
          halo.addColorStop(1, 'rgba(235, 192, 108, 0)');
          ctx.fillStyle = halo;
          ctx.beginPath();
          ctx.arc(0, 0, arm * 1.45, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = `rgba(255, 248, 224, ${(a * 0.88).toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(-arm, 0);
          ctx.lineTo(arm, 0);
          ctx.moveTo(0, -arm);
          ctx.lineTo(0, arm);
          ctx.stroke();
          ctx.restore();
        }

        const rimT = (Math.sin(tick * 0.55) + 1) * 0.5;
        const rimNx = 0.375 + rimT * 0.49;
        const rimNy = 0.518 + Math.sin(rimT * Math.PI) * 0.045;
        const rimPt = mapCoverPoint(rimNx, rimNy, width, height);
        const rimRadius = Math.max(18, width * 0.065);
        const rimGrad = ctx.createRadialGradient(rimPt.x, rimPt.y, 1, rimPt.x, rimPt.y, rimRadius);
        rimGrad.addColorStop(0, 'rgba(255, 242, 200, 0.42)');
        rimGrad.addColorStop(0.5, 'rgba(224, 178, 92, 0.16)');
        rimGrad.addColorStop(1, 'rgba(224, 178, 92, 0)');
        ctx.fillStyle = rimGrad;
        ctx.beginPath();
        ctx.ellipse(rimPt.x, rimPt.y, rimRadius * 1.45, rimRadius * 0.52, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      io.disconnect();
    };
  }, [category, intensity, prefersReduced]);

  return (
    <div ref={containerRef} className={`relative overflow-hidden ${className}`}>
      <ResilientImage
        src={src}
        alt={alt}
        fallbackLabel={fallbackLabel}
        loading={loading}
        className={`w-full h-full object-cover animate-lens-breathe transition-transform duration-700 ease-out group-hover:scale-105 ${imageClassName}`}
      />

      {/* Real-time kinetic living canvas layer for all 4 categories */}
      {!prefersReduced && (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="absolute inset-0 w-full h-full pointer-events-none"
        />
      )}

      {/* Honey warm golden backlit caustic bloom */}
      {!prefersReduced && category === 'honey' && (
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none animate-honey-glow"
          style={{
            background:
              'radial-gradient(circle at 40% 48%, rgba(248, 198, 86, 0.36) 0%, rgba(196, 134, 42, 0.14) 42%, transparent 70%)',
            mixBlendMode: 'screen',
          }}
        />
      )}

      {/* Spices warm golden-crimson glow softly breathing over the spice bowls */}
      {!prefersReduced && category === 'spices-masala' && (
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none animate-honey-glow"
          style={{
            background:
              'radial-gradient(circle at 56% 46%, rgba(242, 166, 54, 0.24) 0%, rgba(204, 72, 36, 0.1) 36%, transparent 66%)',
            mixBlendMode: 'screen',
          }}
        />
      )}

      {/* Copper & Brass / Gate Hardware metallic specular reflection sweep */}
      {!prefersReduced && (category === 'copper-brass' || category === 'gate-hardware') && (
        <div
          aria-hidden="true"
          className="absolute inset-0 overflow-hidden pointer-events-none"
        >
          <div
            className="animate-brass-sweep absolute -inset-y-8 w-[44%]"
            style={{
              background:
                category === 'copper-brass'
                  ? 'linear-gradient(90deg, transparent 0%, rgba(255, 224, 184, 0.1) 20%, rgba(255, 232, 182, 0.36) 48%, rgba(255, 244, 214, 0.16) 62%, transparent 100%)'
                  : 'linear-gradient(90deg, transparent 0%, rgba(236, 240, 244, 0.08) 20%, rgba(255, 255, 255, 0.28) 48%, rgba(230, 236, 240, 0.12) 62%, transparent 100%)',
              mixBlendMode: 'soft-light',
            }}
          />
        </div>
      )}

      {/* Clothing soft sunlit natural daylight sheen */}
      {!prefersReduced && category === 'clothing' && (
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none animate-honey-glow"
          style={{
            background:
              'radial-gradient(circle at 28% 36%, rgba(255, 248, 232, 0.28) 0%, rgba(226, 206, 174, 0.1) 45%, transparent 72%)',
            mixBlendMode: 'soft-light',
          }}
        />
      )}
    </div>
  );
}
