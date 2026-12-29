#!/usr/bin/env node
// ndots — Zero-dependency SVG stroke-to-fill converter for GTK4 icon compatibility.
// Usage: node scripts/build-icons.ts [--src <dir>] [--out <dir>]

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

interface Point {
  x: number
  y: number
}

interface Subpath {
  points: Point[]
  closed: boolean
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..")
const DEFAULT_SRC = path.join(REPO_ROOT, "config/ags/assets/icons")
const DEFAULT_OUT = path.join(REPO_ROOT, "config/ags/assets/icons-compiled")

function parseArgs(argv: string[]): { src: string; out: string } {
  let src = DEFAULT_SRC
  let out = DEFAULT_OUT
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--src" && argv[i + 1]) {
      src = path.resolve(argv[++i])
    } else if (arg === "--out" && argv[i + 1]) {
      out = path.resolve(argv[++i])
    } else if (arg === "-h" || arg === "--help") {
      console.log("Usage: node scripts/build-icons.ts [--src <dir>] [--out <dir>]")
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return { src, out }
}

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1]] = m[2] ?? m[3] ?? ""
  }
  return attrs
}

function num(value: string | undefined, fallback = 0): number {
  if (value === undefined || value.trim() === "") return fallback
  const n = Number.parseFloat(value)
  return Number.isFinite(n) ? n : fallback
}

function fmt(n: number): string {
  const rounded = Math.round(n * 1000) / 1000
  return Object.is(rounded, -0) ? "0" : String(rounded)
}

function dist(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

function dedupe(points: Point[], closed: boolean): Point[] {
  const out: Point[] = []
  for (const p of points) {
    if (out.length === 0 || dist(out[out.length - 1], p) > 1e-4) {
      out.push(p)
    }
  }
  if (closed && out.length > 1 && dist(out[0], out[out.length - 1]) <= 1e-4) {
    out.pop()
  }
  return out
}

function sampleQuad(p0: Point, p1: Point, p2: Point, steps = 12): Point[] {
  const pts: Point[] = []
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    const mt = 1 - t
    pts.push({
      x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
      y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
    })
  }
  return pts
}

function sampleCubic(p0: Point, p1: Point, p2: Point, p3: Point, steps = 16): Point[] {
  const pts: Point[] = []
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    const mt = 1 - t
    pts.push({
      x: mt ** 3 * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t ** 3 * p3.x,
      y: mt ** 3 * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t ** 3 * p3.y,
    })
  }
  return pts
}

function sampleCircle(cx: number, cy: number, r: number, segments = 32): Subpath {
  const points: Point[] = []
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2
    points.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r })
  }
  return { points, closed: true }
}

function sampleRoundedRect(x: number, y: number, w: number, h: number, rx: number, ry: number): Subpath {
  const crx = Math.min(Math.max(rx, 0), w / 2)
  const cry = Math.min(Math.max(ry, 0), h / 2)
  if (crx <= 1e-4 && cry <= 1e-4) {
    return {
      points: [
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ],
      closed: true,
    }
  }
  const points: Point[] = []
  const arcSteps = 8
  const corners: Array<[number, number, number, number]> = [
    [x + w - crx, y + cry, -Math.PI / 2, 0],
    [x + w - crx, y + h - cry, 0, Math.PI / 2],
    [x + crx, y + h - cry, Math.PI / 2, Math.PI],
    [x + crx, y + cry, Math.PI, (3 * Math.PI) / 2],
  ]
  for (const [cx, cy, a0, a1] of corners) {
    for (let i = 0; i <= arcSteps; i++) {
      const a = a0 + ((a1 - a0) * i) / arcSteps
      points.push({ x: cx + Math.cos(a) * crx, y: cy + Math.sin(a) * cry })
    }
  }
  return { points: dedupe(points, true), closed: true }
}

function parsePointsList(raw: string): Point[] {
  const nums = raw.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi)?.map(Number) ?? []
  const pts: Point[] = []
  for (let i = 0; i + 1 < nums.length; i += 2) {
    pts.push({ x: nums[i], y: nums[i + 1] })
  }
  return pts
}

function parsePathData(d: string): Subpath[] {
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? []
  const subpaths: Subpath[] = []
  let current: Subpath | null = null
  let pos: Point = { x: 0, y: 0 }
  let start: Point = { x: 0, y: 0 }
  let cmd = ""
  let i = 0

  const readNum = (): number => {
    const token = tokens[i++]
    const value = Number.parseFloat(token)
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid number in path data near "${token}"`)
    }
    return value
  }

  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i])) {
      cmd = tokens[i++]
    }
    if (!cmd) throw new Error("SVG path data must start with a command")

    const isRel = cmd === cmd.toLowerCase()
    const upper = cmd.toUpperCase()

    if (upper === "M") {
      const x = readNum() + (isRel ? pos.x : 0)
      const y = readNum() + (isRel ? pos.y : 0)
      pos = { x, y }
      start = { x, y }
      current = { points: [{ x, y }], closed: false }
      subpaths.push(current)
      cmd = isRel ? "l" : "L"
    } else if (upper === "L") {
      const x = readNum() + (isRel ? pos.x : 0)
      const y = readNum() + (isRel ? pos.y : 0)
      pos = { x, y }
      current?.points.push({ x, y })
    } else if (upper === "H") {
      const x = readNum() + (isRel ? pos.x : 0)
      pos = { x, y: pos.y }
      current?.points.push({ ...pos })
    } else if (upper === "V") {
      const y = readNum() + (isRel ? pos.y : 0)
      pos = { x: pos.x, y }
      current?.points.push({ ...pos })
    } else if (upper === "Q") {
      const p1 = { x: readNum() + (isRel ? pos.x : 0), y: readNum() + (isRel ? pos.y : 0) }
      const p2 = { x: readNum() + (isRel ? pos.x : 0), y: readNum() + (isRel ? pos.y : 0) }
      current?.points.push(...sampleQuad(pos, p1, p2))
      pos = p2
    } else if (upper === "C") {
      const p1 = { x: readNum() + (isRel ? pos.x : 0), y: readNum() + (isRel ? pos.y : 0) }
      const p2 = { x: readNum() + (isRel ? pos.x : 0), y: readNum() + (isRel ? pos.y : 0) }
      const p3 = { x: readNum() + (isRel ? pos.x : 0), y: readNum() + (isRel ? pos.y : 0) }
      current?.points.push(...sampleCubic(pos, p1, p2, p3))
      pos = p3
    } else if (upper === "Z") {
      if (current) current.closed = true
      pos = { ...start }
      cmd = ""
    } else {
      throw new Error(`Unsupported SVG path command "${cmd}"`)
    }
  }

  return subpaths.map((sp) => ({ points: dedupe(sp.points, sp.closed), closed: sp.closed }))
}

function segmentNormal(a: Point, b: Point): Point {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = Math.hypot(dx, dy) || 1
  return { x: -dy / len, y: dx / len }
}

function pointsToD(pts: Point[]): string {
  if (pts.length === 0) return ""
  return `M ${pts.map((p) => `${fmt(p.x)} ${fmt(p.y)}`).join(" L ")} Z`
}

function circleCapD(c: Point, r: number, segs = 12): string {
  const pts: Point[] = []
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2
    pts.push({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r })
  }
  return pointsToD(pts)
}

function strokeSubpathToFillD(sp: Subpath, strokeWidth: number): string[] {
  const r = strokeWidth / 2
  const pts = sp.points
  if (pts.length === 0) return []
  if (pts.length === 1) return [circleCapD(pts[0], r)]

  const parts: string[] = []
  const segCount = sp.closed ? pts.length : pts.length - 1

  for (let i = 0; i < segCount; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    if (dist(a, b) <= 1e-4) continue
    const n = segmentNormal(a, b)
    parts.push(
      pointsToD([
        { x: a.x + n.x * r, y: a.y + n.y * r },
        { x: b.x + n.x * r, y: b.y + n.y * r },
        { x: b.x - n.x * r, y: b.y - n.y * r },
        { x: a.x - n.x * r, y: a.y - n.y * r },
      ]),
    )
    // Round join/cap disc at each vertex ensures seamless corners and caps.
    parts.push(circleCapD(a, r))
    if (!sp.closed && i === segCount - 1) {
      parts.push(circleCapD(b, r))
    }
  }
  return parts
}

function convertSvg(source: string, fileLabel: string): string {
  const svgOpenMatch = /<svg\b([^>]*)>/i.exec(source)
  if (!svgOpenMatch) {
    throw new Error(`${fileLabel}: missing <svg> root element`)
  }
  const rootAttrs = parseAttrs(svgOpenMatch[1])
  const viewBox = rootAttrs.viewBox ?? `0 0 ${num(rootAttrs.width, 24)} ${num(rootAttrs.height, 24)}`
  const width = rootAttrs.width ?? "24"
  const height = rootAttrs.height ?? "24"
  const rootStrokeWidth = num(rootAttrs["stroke-width"], 2)
  const rootFill = rootAttrs.fill ?? "none"

  const innerStart = svgOpenMatch.index + svgOpenMatch[0].length
  const innerEnd = source.toLowerCase().lastIndexOf("</svg>")
  if (innerEnd < innerStart) {
    throw new Error(`${fileLabel}: missing closing </svg> tag`)
  }
  const body = source.slice(innerStart, innerEnd)

  const outPaths: string[] = []
  const elemRe = /<(path|line|polyline|polygon|circle|rect)\b([^>]*?)\/?\s*>/gi
  let m: RegExpExecArray | null

  while ((m = elemRe.exec(body)) !== null) {
    const tag = m[1].toLowerCase()
    const attrs = parseAttrs(m[2])
    const fill = attrs.fill ?? rootFill
    const strokeWidth = num(attrs["stroke-width"], rootStrokeWidth)
    const hasFill = fill !== "none" && fill !== "transparent"

    if (hasFill && attrs.d) {
      outPaths.push(`<path d="${attrs.d}" fill="currentColor"/>`)
      continue
    }

    let subpaths: Subpath[] = []
    if (tag === "line") {
      subpaths = [
        {
          points: [
            { x: num(attrs.x1), y: num(attrs.y1) },
            { x: num(attrs.x2), y: num(attrs.y2) },
          ],
          closed: false,
        },
      ]
    } else if (tag === "polyline") {
      subpaths = [{ points: parsePointsList(attrs.points ?? ""), closed: false }]
    } else if (tag === "polygon") {
      subpaths = [{ points: parsePointsList(attrs.points ?? ""), closed: true }]
    } else if (tag === "circle") {
      subpaths = [sampleCircle(num(attrs.cx), num(attrs.cy), num(attrs.r))]
    } else if (tag === "rect") {
      const rx = attrs.rx !== undefined ? num(attrs.rx) : num(attrs.ry)
      const ry = attrs.ry !== undefined ? num(attrs.ry) : rx
      subpaths = [sampleRoundedRect(num(attrs.x), num(attrs.y), num(attrs.width), num(attrs.height), rx, ry)]
    } else if (tag === "path") {
      if (!attrs.d) continue
      subpaths = parsePathData(attrs.d)
    }

    const dParts = subpaths.flatMap((sp) => strokeSubpathToFillD(sp, strokeWidth)).filter(Boolean)
    if (dParts.length > 0) {
      outPaths.push(`<path d="${dParts.join(" ")}" fill="currentColor"/>`)
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}">`,
    ...outPaths.map((p) => `  ${p}`),
    `</svg>`,
    "",
  ].join("\n")
}

function main(): void {
  const { src, out } = parseArgs(process.argv.slice(2))
  if (!fs.existsSync(src)) {
    throw new Error(`Icon source directory not found: ${src}`)
  }
  fs.mkdirSync(out, { recursive: true })
  const entries = fs.readdirSync(src).filter((f) => f.toLowerCase().endsWith(".svg")).sort()
  let count = 0
  for (const name of entries) {
    const inPath = path.join(src, name)
    const outPath = path.join(out, name)
    const raw = fs.readFileSync(inPath, "utf8")
    const converted = convertSvg(raw, name)
    fs.writeFileSync(outPath, converted, "utf8")
    count++
  }
  console.log(`build-icons: converted ${count} icon(s) -> ${out}`)
}

main()
