"use client";

import { useEffect, useRef } from "react";

const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

/**
 * Fluted architectural glass: diagonal cylindrical ribs refract a smooth, slowly drifting field of
 * warm studio light - peach, rose, coral, soft violet and bright white. No noise, no smoke: just
 * clean directional gradients bent by the ribs, with crisp specular rims, fading into pure white
 * on the left so the headline stays perfectly legible.
 */
const FRAG = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime;
out vec4 outColor;

vec3 lightField(vec2 uv, float t) {
  float drift = t * 0.05;
  vec3 col = vec3(1.0, 0.985, 0.975);
  float key = smoothstep(0.9, 0.1, distance(uv, vec2(0.72 + 0.06 * sin(drift), 0.30)));
  col = mix(col, vec3(1.0, 1.0, 1.0), key * 0.6);
  float peach = smoothstep(0.75, 0.05, distance(uv, vec2(0.55 + 0.08 * sin(drift * 0.7 + 1.3), 0.55)));
  col = mix(col, vec3(1.0, 0.62, 0.42), peach * 0.9);
  float rose = smoothstep(0.8, 0.1, distance(uv, vec2(0.85 - 0.05 * sin(drift * 0.9 + 2.1), 0.75)));
  col = mix(col, vec3(0.96, 0.30, 0.52), rose * 0.85);
  float coral = smoothstep(0.6, 0.0, distance(uv, vec2(0.35 + 0.07 * sin(drift * 0.8 + 4.0), 0.85)));
  col = mix(col, vec3(1.0, 0.45, 0.30), coral * 0.85);
  float violet = smoothstep(0.7, 0.05, distance(uv, vec2(0.15, 0.4 + 0.1 * sin(drift * 0.6))));
  col = mix(col, vec3(0.62, 0.40, 0.95), violet * 0.6);
  return col;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float aspect = uRes.x / uRes.y;
  vec2 p = vec2(uv.x * aspect, uv.y);
  float t = uTime;

  float angle = 0.42;
  vec2 axis = vec2(cos(angle), sin(angle));
  vec2 nrm = vec2(-axis.y, axis.x);
  float along = dot(p, axis);
  float across = dot(p, nrm);

  float ribs = 11.0;
  float x = across * ribs;
  float rib = fract(x);
  float ribId = floor(x);
  float bend = sin((rib - 0.5) * 3.14159);
  vec2 warped = p - nrm * bend * 0.055;
  vec2 fuv = vec2(warped.x / aspect, warped.y);
  vec3 col = lightField(fuv, t);
  float ca = 0.006 * bend;
  col.r = mix(col.r, lightField(vec2((warped.x + ca) / aspect, warped.y), t).r, 0.6);
  col.b = mix(col.b, lightField(vec2((warped.x - ca) / aspect, warped.y), t).b, 0.6);

  float edge = smoothstep(0.0, 0.06, rib) * smoothstep(1.0, 0.94, rib);
  float rim = 1.0 - edge;
  float sheen = pow(max(0.0, bend), 2.0) * 0.22;
  col += vec3(1.0) * (rim * 0.28 + sheen);
  float seam = smoothstep(0.5, 0.0, rib) * smoothstep(1.0, 0.5, rib);
  col *= 1.0 - seam * 0.0;
  float shade = pow(abs(rib - 0.5) * 2.0, 2.5);
  col *= 1.0 - shade * 0.10;

  float sparkle = smoothstep(0.995, 1.0, sin(along * 40.0 + ribId * 7.0 + t * 0.3)) * rim;
  col += vec3(1.0) * sparkle * 0.5;

  float leftFade = smoothstep(0.02, 0.52, uv.x + uv.y * 0.18 - 0.08);
  col = mix(vec3(1.0), col, leftFade);
  float bottomFade = smoothstep(0.0, 0.28, uv.y);
  col = mix(vec3(1.0), col, bottomFade);
  outColor = vec4(col, 1.0);
}
`;

/**
 * Full-bleed WebGL2 fluted-glass canvas behind the hero. Pauses when the tab hides or the hero
 * leaves the viewport, and renders one still frame under reduced motion.
 */
export function FlutedGlassCanvas({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const gl = canvas?.getContext("webgl2", { antialias: true, alpha: false });
    if (!canvas || !gl) return;

    const compile = (type: number, src: string) => {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        console.error("fluted-glass shader:", gl.getShaderInfoLog(shader));
        return null;
      }
      return shader;
    };
    const vs = compile(gl.VERTEX_SHADER, VERT);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG);
    const program = gl.createProgram();
    if (!vs || !fs || !program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const uRes = gl.getUniformLocation(program, "uRes");
    const uTime = gl.getUniformLocation(program, "uTime");

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let inView = true;
    const start = performance.now();

    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(canvas.clientWidth * dpr);
      const h = Math.round(canvas.clientHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
      gl.uniform2f(uRes, w, h);
      gl.uniform1f(uTime, (performance.now() - start) / 1000);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const loop = () => {
      draw();
      if (!reduce) raf = requestAnimationFrame(loop);
    };
    const sync = () => {
      cancelAnimationFrame(raf);
      if (reduce) {
        draw();
        return;
      }
      if (!document.hidden && inView) raf = requestAnimationFrame(loop);
    };

    const observer = new IntersectionObserver(([entry]) => {
      inView = Boolean(entry?.isIntersecting);
      sync();
    });
    observer.observe(canvas);
    document.addEventListener("visibilitychange", sync);
    sync();

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  return <canvas ref={canvasRef} aria-hidden="true" className={className ?? "pointer-events-none absolute inset-0 z-0 h-full w-full"} />;
}
