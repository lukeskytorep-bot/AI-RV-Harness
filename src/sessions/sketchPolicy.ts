import { analyzeRepetitiveOutput, type RepetitionInspection } from "./repetitionGuard";

export const SKETCH_LIMITS = { observe: 144, stroke: 128, rows: 32, width: 256, rowBuffer: 4096 } as const;

export interface SketchContext {
  family: "rv-lite" | "rcp" | "telepathy" | "custom";
  role: "viewer" | "sender" | "receiver" | "monitor" | "judge";
  phase: "blind" | "reveal";
  prompt: number;
  task: "standard" | "special";
  variant?: "core" | "extended";
  round?: number;
  training?: boolean;
}

export type SketchPolicy = { prompt: 2 | 3 | 4; deepening: boolean };

export function sketchPolicyFor(context: SketchContext): SketchPolicy | undefined {
  const { family, role, phase, task, prompt } = context;
  if (family === "rv-lite" && role === "viewer" && phase === "blind" && task === "standard"
    && (prompt === 2 || prompt === 3 || prompt === 4)) {
    return { prompt, deepening: prompt === 3 && context.variant === "extended" };
  }
}

// No mandatory headings. Require descriptive content before a spontaneous
// drawing. An interrupted line, a code fence or an acknowledgement alone cannot
// establish completion. Extended also needs material beyond an initial touch.
export function usefulBeforeLoop(raw: string, finding: RepetitionInspection, policy: SketchPolicy) {
  if (finding.loopStart === undefined) return false;
  const before = raw.slice(0, finding.loopStart);
  if (analyzeRepetitiveOutput(before.trimEnd()).severity === "stop") return false;
  const text = before.replace(/^\s*(?:`{3,}|~{3,}|#{1,6}\s).*$/gm, "");
  const observations = text.split(/\r?\n/).filter(line => !/^\s*(?:i am ready|ready to|waiting for|please provide|i will now|jestem gotow|czekam na|proszę o|teraz wykonam)/i.test(line));
  const words = observations.join(" ").toLowerCase().match(/\p{L}{2,}/gu) ?? [];
  const data = new Set(words.filter(w => !/^(?:ready|ok|yes|gotowe|tak|start|step|krok|phase|faza|ascii|sketch|szkic|mapa|map|vector|wektor|deepening|movement)$/.test(w)));
  if (policy.prompt === 4) {
    return data.size >= 2 || /[|+\/\\╱╲┌└][\-_=|+\/\\─│]{1,}/u.test(before);
  }
  return data.size >= (policy.deepening ? 8 : 4);
}

const glyph = /[-_=+*~|.:/\\<>[\]{}()^#%─-╿↑↓←→]/u;
const structural = /[|+\/\\<>[\]{}()^─-╿↑↓←→]/u;
const diagramHint = /\b(?:sketch(?:es)?|ascii|szkic\w*|rysunek|mapa|map|diagram)\b/i;

// UTF-16 offsets for slicing, Unicode scalar columns with 4-column tab stops.
// Keep only one bounded row and its predecessor. Scan every scalar once.
export function createStructuralSketchScanner() {
  let offset = 0, rowStart = 0, column = 0, lastInk = 0, marks = 0, run = 0;
  let row = "", last = "", previous = "", repeats = 0, first = 0, keep = 0;
  let markers = 0, lastMarker = false;
  let art = false, hint = false, prose = false, overflow = false;
  let fence = "", code = false, high = "";
  let segment = 0, segmentStart = 0, segmentArt = false;
  let leading = true, possibleFence = false, pendingStroke = -1;
  let finding: RepetitionInspection | undefined;
  function stop(rule: string, loopStart: number, cutAt: number, measured: number) {
    finding = { severity: "stop", kind: "ascii_sketch", rule, loopStart, cutAt, measured };
  }
  function finishLine() {
    const boundary = row.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (boundary && !overflow && (!fence || (boundary[1].startsWith(fence) && !boundary[2].trim()))) {
      code = !fence && !/^(?:ascii|text|plain(?:text)?|diagram|sketch)?$/i.test(boundary[2].trim());
      fence = fence ? "" : boundary[1];
      hint = false;
      repeats = 0;
    } else {
      // A shorter tilde run or one followed by ink cannot close the active fence.
      if (pendingStroke >= 0) {
        stop("ascii-long-stroke", pendingStroke, pendingStroke + 64, SKETCH_LIMITS.stroke);
        return;
      }
      const drawing = !code && !overflow && !prose && !lastMarker && marks > 0 && (art || !!fence || hint || marks >= 4 && !/^\s*([-*_=])\1+\s*$/.test(row));
      if (drawing) {
        if (previous !== row || !repeats) { first = rowStart; keep = rowStart + row.length; repeats = 0; }
        previous = row;
        if (++repeats === SKETCH_LIMITS.rows) stop("ascii-identical-rows", first, keep, repeats);
      } else repeats = 0;
      hint = drawing || diagramHint.test(row);
    }
    column = lastInk = marks = run = 0;
    row = last = "";
    segment = 0;
    segmentArt = possibleFence = false;
    pendingStroke = -1;
    leading = true;
    markers = 0;
    lastMarker = art = prose = overflow = false;
  }
  function scan(c: string) {
    if (c === "\r") { offset++; return; }
    if (c === "\n") { finishLine(); rowStart = ++offset; return; }
    if (row.length < SKETCH_LIMITS.rowBuffer) row += c;
    else overflow = true;
    column += c === "\t" ? 4 - column % 4 : 1;
    run = c === last ? run + 1 : 1;
    last = c;
    offset += c.length;
    if (code) return;
    if (!glyph.test(c)) {
      segment = 0;
      segmentArt = false;
    }
    if (/\s/u.test(c)) return;
    if (leading) possibleFence = c === "~" && (!fence || fence[0] === "~");
    else if (c !== "~" || run === 1) possibleFence = false;
    leading = false;
    if (!possibleFence && pendingStroke >= 0) {
      stop("ascii-long-stroke", pendingStroke, pendingStroke + 64, SKETCH_LIMITS.stroke);
      return;
    }
    if (!glyph.test(c)) {
      // Sparse alphanumeric labels inside a diagram, e.g. | A |.
      if (marks && !lastMarker && /[A-Za-z0-9]/.test(c)) {
        markers++;
        lastMarker = true;
      } else prose = true;
      return;
    }
    lastMarker = false;
    marks++;
    art ||= structural.test(c);
    // A standalone Markdown rule outside a drawing and a possible fence
    // are ambiguous. A structural neighbour or sketch caption disambiguates.
    if (possibleFence) {
      if (fence && run === SKETCH_LIMITS.stroke) pendingStroke = offset - run;
      return;
    }
    // Count uninterrupted drawing ink separately from a preceding caption.
    if (prose && c === "]" && !segment) return;
    if (!segment) segmentStart = offset - c.length;
    segment++;
    segmentArt ||= structural.test(c);
    if (run === SKETCH_LIMITS.stroke && (art || hint || fence || !/[-*_=]/.test(c) || marks > run)
      && (!prose || art || hint || fence || diagramHint.test(row))) {
      stop("ascii-long-stroke", offset - run, offset - run + 64, run);
    } else if (prose && segment > SKETCH_LIMITS.width && (segmentArt || fence || hint)) {
      stop("ascii-row-width", segmentStart, offset - c.length, segment);
    } else if (column > SKETCH_LIMITS.observe && !prose) {
      // Sparse markers may be part of a diagram. Dense data and labels
      // must not become emergency width stops.
      const structure = marks >= 4 && markers * 3 <= marks && (art || hint || fence || marks > run);
      if (structure && column > SKETCH_LIMITS.width && lastInk) {
        stop("ascii-row-width", rowStart, lastInk, column);
      }
    }
    if (column <= SKETCH_LIMITS.width) lastInk = offset;
  }
  return {
    push(chunk: string) {
      const input = high + chunk;
      high = /[\ud800-\udbff]$/.test(input) ? input.slice(-1) : "";
      for (const c of high ? input.slice(0, -1) : input) {
        if (finding) break;
        scan(c);
      }
      return finding;
    },
    finish() {
      if (!finding && high) scan(high);
      if (!finding && row) finishLine();
      return finding;
    },
  };
}

export function inspectStructuralSketch(content: string) {
  const scanner = createStructuralSketchScanner();
  return scanner.push(content) ?? scanner.finish();
}
