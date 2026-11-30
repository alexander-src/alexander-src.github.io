/**
 * Client-side oa Compare Gate, Suite Budgets (oa.toml), and Profile Diff playground.
 * Mirrors oa's Rust src/stats.rs, src/session.rs, src/suite.rs, and src/profile_diff.rs:
 *   - Compare Gate: linear-interpolated percentiles, Mann-Whitney U with tie/continuity
 *     correction, seeded Xorshift64 bootstrap 95% CI, Pareto + SHA-256 gate, inline SVG
 *   - Suite Budgets (oa.toml): strict TOML subset parser, --tag/--filter selection,
 *     max_wall_ms / max_rss_kib OA005 budgets, OA001..OA005 Text/JSON/SARIF 2.1.0
 *   - Profile Diff: folded-stack self/inclusive attribution (recursive frame dedup),
 *     percentage-point shifts, theme-aware CSP-safe diverging SVG bar chart
 */
(function () {
  "use strict";

  const MASK_U64 = 0xffffffffffffffffn;
  const BOOTSTRAP_SEED = 0x0a5eed2026112601n;
  const DEFAULT_RESAMPLES = 2000;
  const SVG_NS = "http://www.w3.org/2000/svg";

  const PRESETS = [
    {
      id: "real-speedup",
      label: "Real speedup (1.42x, p < 0.001)",
      note: "Tight ABBA pairs with verified speedup and slightly lower Peak RSS (Faster / PASS)",
      baselineMs: [140.4, 143.8, 141.1, 144.6, 139.9, 142.9, 141.7, 143.2, 142.3, 140.8],
      candidateMs: [100.8, 99.2, 101.4, 98.9, 100.2, 99.6, 101.1, 99.4, 100.5, 99.8],
      baselineRssMb: 64.0,
      candidateRssMb: 62.8,
      thresholdPct: 3,
      alpha: 0.01,
      maxRssRegressionPct: 10,
      equivalent: true,
    },
    {
      id: "thermal-noise",
      label: "Laptop thermal noise (1.06x, p = 0.38)",
      note: "Overlapping frequency-scaling jitter whose 95% CI crosses 1.00x (Noise / REJECTED)",
      baselineMs: [93.4, 114.6, 106.5, 121.2, 97.1, 111.4, 96.2, 105.9, 118.0, 102.2],
      candidateMs: [108.4, 100.4, 95.8, 117.6, 99.6, 110.2, 98.4, 105.1, 94.9, 99.8],
      baselineRssMb: 64.0,
      candidateRssMb: 64.1,
      thresholdPct: 3,
      alpha: 0.01,
      maxRssRegressionPct: 10,
      equivalent: true,
    },
    {
      id: "pareto-rss",
      label: "Memory trade-off (1.35x wall, +48% RSS)",
      note: "Faster wall time achieved by inflating Peak RSS beyond +10% limit (ParetoWarning)",
      baselineMs: [133.6, 136.8, 134.2, 137.1, 134.9, 136.0, 133.9, 135.7, 134.5, 135.4],
      candidateMs: [100.9, 99.1, 100.4, 99.5, 101.2, 99.3, 100.1, 99.7, 100.6, 99.8],
      baselineRssMb: 64.0,
      candidateRssMb: 94.7,
      thresholdPct: 3,
      alpha: 0.01,
      maxRssRegressionPct: 10,
      equivalent: true,
    },
    {
      id: "equivalence-fail",
      label: "Output mismatch (2.10x, wrong SHA-256)",
      note: "Large apparent speedup rejected immediately because stdout/file SHA-256 diverged",
      baselineMs: [208.1, 212.4, 209.2, 211.8, 210.3, 209.7, 211.1, 208.9, 210.6, 209.4],
      candidateMs: [100.6, 99.3, 100.4, 99.6, 100.1, 99.8, 100.9, 99.4, 100.2, 99.7],
      baselineRssMb: 64.0,
      candidateRssMb: 60.0,
      thresholdPct: 3,
      alpha: 0.01,
      maxRssRegressionPct: 10,
      equivalent: false,
    },
    {
      id: "perf-regression",
      label: "Performance regression (+18%, p = 0.002)",
      note: "Statistically significant slowdown with 95% CI entirely below 1 / 1.03 (Regression)",
      baselineMs: [95.2, 101.6, 98.4, 117.1, 100.3, 97.0, 103.4, 119.5, 99.7, 101.1],
      candidateMs: [118.4, 122.9, 116.5, 125.4, 119.1, 112.8, 121.6, 115.2, 117.9, 119.8],
      baselineRssMb: 64.0,
      candidateRssMb: 64.2,
      thresholdPct: 3,
      alpha: 0.01,
      maxRssRegressionPct: 10,
      equivalent: true,
    },
  ];

  function parseSamples(raw) {
    if (Array.isArray(raw)) {
      const out = [];
      for (let i = 0; i < raw.length; i++) {
        const v = Number(raw[i]);
        if (!Number.isFinite(v) || v <= 0) {
          return { error: "All timing samples must be positive finite numbers (ms)." };
        }
        out.push(v);
      }
      if (!out.length) return { error: "Provide at least two positive timing samples (ms)." };
      return { samples: out };
    }
    const text = String(raw || "").trim();
    if (!text) return { error: "Provide at least two positive timing samples (ms)." };
    const tokens = text.split(/[\s,;]+/).filter(Boolean);
    const samples = [];
    for (let i = 0; i < tokens.length; i++) {
      const clean = tokens[i].replace(/ms$/i, "");
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(clean)) {
        return { error: "Invalid timing sample '" + tokens[i] + "'. Enter positive numbers in ms." };
      }
      const val = Number(clean);
      if (!Number.isFinite(val) || val <= 0) {
        return { error: "Timing sample '" + tokens[i] + "' must be a positive number > 0 ms." };
      }
      samples.push(val);
    }
    return { samples: samples };
  }

  function percentileSorted(sorted, p) {
    if (!sorted.length) return 0;
    if (sorted.length === 1) return sorted[0];
    const clamped = Math.max(0, Math.min(1, p));
    const idx = clamped * (sorted.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    const frac = idx - lo;
    return sorted[lo] * (1 - frac) + sorted[hi] * frac;
  }

  function summarize(samples) {
    const sorted = (Array.isArray(samples) ? samples : [])
      .map(Number)
      .filter(Number.isFinite)
      .sort(function (a, b) {
        return a - b;
      });
    if (!sorted.length) {
      return {
        count: 0,
        minMs: 0,
        q1Ms: 0,
        medianMs: 0,
        q3Ms: 0,
        meanMs: 0,
        p95Ms: 0,
        maxMs: 0,
        madMs: 0,
        iqrMs: 0,
        cvPct: 0,
      };
    }
    const n = sorted.length;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += sorted[i];
    const mean = sum / n;
    const median = percentileSorted(sorted, 0.5);
    const q1 = percentileSorted(sorted, 0.25);
    const q3 = percentileSorted(sorted, 0.75);
    const p95 = percentileSorted(sorted, 0.95);
    const absDevs = sorted
      .map(function (v) {
        return Math.abs(v - median);
      })
      .sort(function (a, b) {
        return a - b;
      });
    const mad = percentileSorted(absDevs, 0.5);

    let variance = 0;
    if (n > 1) {
      let sq = 0;
      for (let i = 0; i < n; i++) {
        const d = sorted[i] - mean;
        sq += d * d;
      }
      variance = sq / (n - 1);
    }
    const stddev = Math.sqrt(Math.max(0, variance));
    const cvPct = mean > 1e-12 && Number.isFinite(stddev) ? (stddev / mean) * 100 : 0;

    return {
      count: n,
      minMs: sorted[0],
      q1Ms: q1,
      medianMs: median,
      q3Ms: q3,
      meanMs: mean,
      p95Ms: p95,
      maxMs: sorted[n - 1],
      madMs: mad,
      iqrMs: q3 - q1,
      cvPct: cvPct,
    };
  }

  /**
   * Abramowitz & Stegun 7.1.26 error function approximation (max error < 1.5e-7).
   * Exact port of oa/src/stats.rs erfc_approx().
   */
  function erfcApprox(x) {
    const z = Math.abs(x);
    const t = 1.0 / (1.0 + 0.5 * z);
    const ans =
      t *
      Math.exp(
        -z * z -
          1.26551223 +
          t *
            (1.00002368 +
              t *
                (0.37409196 +
                  t *
                    (0.09678418 +
                      t *
                        (-0.18628806 +
                          t *
                            (0.27886807 +
                              t *
                                (-1.13520398 +
                                  t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))
      );
    return x >= 0 ? ans : 2.0 - ans;
  }

  /**
   * Two-sided Mann-Whitney U p-value with tie correction and continuity correction.
   * Exact port of oa/src/stats.rs mann_whitney_u_pvalue().
   */
  function mannWhitneyUPvalue(a, b) {
    const combined = [];
    let n1 = 0;
    let n2 = 0;
    for (let i = 0; i < a.length; i++) {
      if (Number.isFinite(a[i])) {
        combined.push([a[i], 0]);
        n1 += 1;
      }
    }
    for (let i = 0; i < b.length; i++) {
      if (Number.isFinite(b[i])) {
        combined.push([b[i], 1]);
        n2 += 1;
      }
    }
    if (n1 === 0 || n2 === 0) return 1.0;

    combined.sort(function (x, y) {
      return x[0] - y[0];
    });

    const total = combined.length;
    let rankSumA = 0;
    let tieTerm = 0;
    let i = 0;
    while (i < total) {
      let j = i + 1;
      while (j < total && Math.abs(combined[j][0] - combined[i][0]) <= 1e-12) {
        j += 1;
      }
      const tieCount = j - i;
      if (tieCount > 1) {
        tieTerm += tieCount * tieCount * tieCount - tieCount;
      }
      const avgRank = (i + 1 + j) / 2.0;
      for (let k = i; k < j; k++) {
        if (combined[k][1] === 0) {
          rankSumA += avgRank;
        }
      }
      i = j;
    }

    const u1 = rankSumA - (n1 * (n1 + 1)) / 2.0;
    const u2 = n1 * n2 - u1;
    const u = Math.min(u1, u2);
    const mu = (n1 * n2) / 2.0;
    const nf = n1 + n2;

    const varFactor = nf > 1 ? nf + 1 - tieTerm / (nf * (nf - 1)) : 0;
    const sigma = Math.sqrt(((n1 * n2) / 12.0) * Math.max(0, varFactor));
    if (sigma <= 1e-12) return 1.0;

    const z = Math.max(0, mu - u - 0.5) / sigma;
    return Math.max(0, Math.min(1, erfcApprox(z / Math.SQRT2)));
  }

  function makeXorshift64(seed) {
    let state = seed === 0n ? 0x9e3779b97f4a7c15n : seed & MASK_U64;
    return function nextIndex(bound) {
      state = (state ^ ((state << 13n) & MASK_U64)) & MASK_U64;
      state = (state ^ (state >> 7n)) & MASK_U64;
      state = (state ^ ((state << 17n) & MASK_U64)) & MASK_U64;
      return Number(state % BigInt(bound));
    };
  }

  function safeRatio(a, b) {
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0) return 1.0;
    if (a <= 1e-12 && b <= 1e-12) return 1.0;
    if (b <= 1e-12) return 1.0;
    const r = a / b;
    return Number.isFinite(r) ? r : 1.0;
  }

  function sanitizeMinSpeedup(minSpeedup) {
    if (Number.isFinite(minSpeedup) && minSpeedup > 1.0) return minSpeedup;
    if (Number.isFinite(minSpeedup)) return 1.001;
    return 1.03;
  }

  function sanitizeAlpha(alpha) {
    if (Number.isFinite(alpha)) return Math.max(1e-6, Math.min(1.0, alpha));
    return 0.01;
  }

  /**
   * Deterministic seeded bootstrap 95% confidence interval for baseline / candidate ratio.
   * Exact bit-for-bit port of oa/src/stats.rs bootstrap_speedup_ci().
   */
  function bootstrapSpeedupCi(baseline, candidate, resamples) {
    const count = resamples === undefined ? DEFAULT_RESAMPLES : resamples;
    if (!baseline || !candidate || !baseline.length || !candidate.length || count <= 0) {
      return [1.0, 1.0];
    }

    const paired = baseline.length === candidate.length;
    const nextIdx = makeXorshift64(BOOTSTRAP_SEED);
    const ratios = new Array(count);

    if (paired) {
      const baseRatios = [];
      for (let i = 0; i < baseline.length; i++) {
        if (Number.isFinite(baseline[i]) && Number.isFinite(candidate[i])) {
          baseRatios.push(safeRatio(baseline[i], candidate[i]));
        }
      }
      if (!baseRatios.length) return [1.0, 1.0];
      const first = baseRatios[0];
      let allSame = true;
      for (let i = 1; i < baseRatios.length; i++) {
        if (Math.abs(baseRatios[i] - first) > 1e-12) {
          allSame = false;
          break;
        }
      }
      if (allSame) return [first, first];

      const n = baseRatios.length;
      const scratch = new Array(n);
      for (let r = 0; r < count; r++) {
        for (let i = 0; i < n; i++) {
          scratch[i] = baseRatios[nextIdx(n)];
        }
        scratch.sort(function (x, y) {
          return x - y;
        });
        ratios[r] = percentileSorted(scratch, 0.5);
      }
    } else {
      const cleanA = baseline.filter(function (v) {
        return Number.isFinite(v) && v >= 0;
      });
      const cleanB = candidate.filter(function (v) {
        return Number.isFinite(v) && v >= 0;
      });
      if (!cleanA.length || !cleanB.length) return [1.0, 1.0];
      const a0 = cleanA[0];
      const b0 = cleanB[0];
      const allSameA = cleanA.every(function (v) {
        return Math.abs(v - a0) <= 1e-12;
      });
      const allSameB = cleanB.every(function (v) {
        return Math.abs(v - b0) <= 1e-12;
      });
      if (allSameA && allSameB) {
        const r = safeRatio(a0, b0);
        return [r, r];
      }

      const na = cleanA.length;
      const nb = cleanB.length;
      const sa = new Array(na);
      const sb = new Array(nb);
      for (let r = 0; r < count; r++) {
        for (let i = 0; i < na; i++) sa[i] = cleanA[nextIdx(na)];
        for (let i = 0; i < nb; i++) sb[i] = cleanB[nextIdx(nb)];
        sa.sort(function (x, y) {
          return x - y;
        });
        sb.sort(function (x, y) {
          return x - y;
        });
        ratios[r] = safeRatio(percentileSorted(sa, 0.5), percentileSorted(sb, 0.5));
      }
    }

    ratios.sort(function (x, y) {
      return x - y;
    });
    const lo = percentileSorted(ratios, 0.025);
    const hi = percentileSorted(ratios, 0.975);
    if (Number.isFinite(lo) && Number.isFinite(hi)) {
      return lo <= hi ? [lo, hi] : [hi, lo];
    }
    return [1.0, 1.0];
  }

  function compareSamples(baselineMs, candidateMs, minSpeedup, alpha) {
    const cleanMinSpeedup = sanitizeMinSpeedup(minSpeedup);
    const cleanAlpha = sanitizeAlpha(alpha);
    const baseline = summarize(baselineMs);
    const candidate = summarize(candidateMs);
    const speedupMedian =
      baseline.count > 0 && candidate.count > 0
        ? safeRatio(baseline.medianMs, candidate.medianMs)
        : 1.0;

    let pairedRatioMedian = speedupMedian;
    if (baselineMs.length === candidateMs.length && baselineMs.length > 0) {
      const pairRatios = [];
      for (let i = 0; i < baselineMs.length; i++) {
        if (Number.isFinite(baselineMs[i]) && Number.isFinite(candidateMs[i])) {
          pairRatios.push(safeRatio(baselineMs[i], candidateMs[i]));
        }
      }
      if (pairRatios.length) {
        pairRatios.sort(function (x, y) {
          return x - y;
        });
        pairedRatioMedian = percentileSorted(pairRatios, 0.5);
      } else {
        pairedRatioMedian = 1.0;
      }
    }

    const ci = bootstrapSpeedupCi(baselineMs, candidateMs, DEFAULT_RESAMPLES);
    const ci95Low = ci[0];
    const ci95High = ci[1];
    const mannWhitneyP = mannWhitneyUPvalue(baselineMs, candidateMs);

    let verdict;
    let reason;
    if (baseline.count === 0 || candidate.count === 0) {
      verdict = "Noise";
      reason = "insufficient finite timing samples";
    } else if (ci95Low >= cleanMinSpeedup && mannWhitneyP <= cleanAlpha) {
      verdict = "Faster";
      reason =
        "verified " +
        pairedRatioMedian.toFixed(2) +
        "x speedup (95% CI [" +
        ci95Low.toFixed(2) +
        "x, " +
        ci95High.toFixed(2) +
        "x], p=" +
        mannWhitneyP.toFixed(4) +
        ")";
    } else if (ci95High <= 1.0 / cleanMinSpeedup && mannWhitneyP <= cleanAlpha) {
      verdict = "Slower";
      reason =
        "regression " +
        pairedRatioMedian.toFixed(2) +
        "x (95% CI [" +
        ci95Low.toFixed(2) +
        "x, " +
        ci95High.toFixed(2) +
        "x], p=" +
        mannWhitneyP.toFixed(4) +
        ")";
    } else {
      verdict = "Noise";
      reason =
        "not statistically significant (" +
        pairedRatioMedian.toFixed(2) +
        "x, 95% CI [" +
        ci95Low.toFixed(2) +
        "x, " +
        ci95High.toFixed(2) +
        "x], p=" +
        mannWhitneyP.toFixed(4) +
        ", threshold >=" +
        cleanMinSpeedup.toFixed(2) +
        "x at alpha=" +
        cleanAlpha.toFixed(3) +
        ")";
    }

    return {
      baseline: baseline,
      candidate: candidate,
      speedupMedian: speedupMedian,
      pairedRatioMedian: pairedRatioMedian,
      ci95Low: ci95Low,
      ci95High: ci95High,
      mannWhitneyP: mannWhitneyP,
      minSpeedup: cleanMinSpeedup,
      alpha: cleanAlpha,
      verdict: verdict,
      reason: reason,
    };
  }

  function evaluateGate(input) {
    const opts = input || {};
    const baseParsed = parseSamples(opts.baselineMs);
    if (baseParsed.error) return { error: "Baseline: " + baseParsed.error };
    const candParsed = parseSamples(opts.candidateMs);
    if (candParsed.error) return { error: "Candidate: " + candParsed.error };

    const baselineMs = baseParsed.samples;
    const candidateMs = candParsed.samples;
    if (baselineMs.length < 2 || candidateMs.length < 2) {
      return { error: "Enter at least 2 positive timing samples for both Baseline and Candidate." };
    }

    const thresholdPct =
      Number.isFinite(Number(opts.thresholdPct)) && Number(opts.thresholdPct) >= 0.1
        ? Number(opts.thresholdPct)
        : 3.0;
    const minSpeedup = 1.0 + thresholdPct / 100.0;
    const alpha = sanitizeAlpha(Number(opts.alpha !== undefined ? opts.alpha : 0.01));

    const baselineRssMb =
      Number.isFinite(Number(opts.baselineRssMb)) && Number(opts.baselineRssMb) > 0
        ? Number(opts.baselineRssMb)
        : 64.0;
    const candidateRssMb =
      Number.isFinite(Number(opts.candidateRssMb)) && Number(opts.candidateRssMb) > 0
        ? Number(opts.candidateRssMb)
        : 64.0;
    const maxRssRegressionPct =
      Number.isFinite(Number(opts.maxRssRegressionPct)) && Number(opts.maxRssRegressionPct) >= 0
        ? Number(opts.maxRssRegressionPct)
        : 10.0;
    const equivalent = opts.equivalent !== undefined ? Boolean(opts.equivalent) : true;

    const stats = compareSamples(baselineMs, candidateMs, minSpeedup, alpha);
    const rssRatio = safeRatio(candidateRssMb, baselineRssMb);
    const rssDeltaPct = (rssRatio - 1.0) * 100.0;
    const wallDeltaPct = (safeRatio(stats.candidate.medianMs, stats.baseline.medianMs) - 1.0) * 100.0;

    let verdict;
    let passed;
    let tone;
    let reason;

    if (!equivalent) {
      verdict = "EquivalenceFailed";
      passed = false;
      tone = "block";
      reason =
        "Equivalence gate rejected candidate (SHA-256 output mismatch) despite " +
        stats.speedupMedian.toFixed(2) +
        "x wall speedup (p=" +
        stats.mannWhitneyP.toFixed(4) +
        ").";
    } else if (stats.verdict === "Slower") {
      verdict = "Regression";
      passed = false;
      tone = "block";
      reason =
        "Statistically significant regression: " +
        stats.speedupMedian.toFixed(2) +
        "x (" +
        (wallDeltaPct >= 0 ? "+" : "") +
        wallDeltaPct.toFixed(1) +
        "% wall time, 95% CI [" +
        stats.ci95Low.toFixed(2) +
        "x, " +
        stats.ci95High.toFixed(2) +
        "x], p=" +
        stats.mannWhitneyP.toFixed(4) +
        ").";
    } else if (rssDeltaPct > maxRssRegressionPct + 1e-9) {
      verdict = "ParetoWarning";
      passed = false;
      tone = "warn";
      reason =
        "RSS guardrail triggered: Peak RSS grew +" +
        rssDeltaPct.toFixed(1) +
        "% (" +
        baselineRssMb.toFixed(1) +
        " -> " +
        candidateRssMb.toFixed(1) +
        " MiB, limit +" +
        maxRssRegressionPct.toFixed(1) +
        "%) despite " +
        stats.speedupMedian.toFixed(2) +
        "x wall ratio (p=" +
        stats.mannWhitneyP.toFixed(4) +
        ").";
    } else if (stats.verdict === "Faster") {
      verdict = "Faster";
      passed = true;
      tone = "ok";
      reason =
        "Verified " +
        stats.speedupMedian.toFixed(2) +
        "x speedup (95% CI [" +
        stats.ci95Low.toFixed(2) +
        "x, " +
        stats.ci95High.toFixed(2) +
        "x], p=" +
        stats.mannWhitneyP.toFixed(4) +
        "; Peak RSS " +
        (rssDeltaPct >= 0 ? "+" : "") +
        rssDeltaPct.toFixed(1) +
        "% within +" +
        maxRssRegressionPct.toFixed(1) +
        "% limit).";
    } else {
      verdict = "Noise";
      passed = false;
      tone = "warn";
      reason =
        "Rejected as noise: " +
        stats.speedupMedian.toFixed(2) +
        "x (95% CI [" +
        stats.ci95Low.toFixed(2) +
        "x, " +
        stats.ci95High.toFixed(2) +
        "x], p=" +
        stats.mannWhitneyP.toFixed(4) +
        "; requires CI low >=" +
        minSpeedup.toFixed(2) +
        "x and p <=" +
        alpha +
        ").";
    }

    return {
      verdict: verdict,
      passed: passed,
      exitCode: passed ? 0 : 1,
      tone: tone,
      reason: reason,
      baselineMs: baselineMs,
      candidateMs: candidateMs,
      baselineRssMb: baselineRssMb,
      candidateRssMb: candidateRssMb,
      rssDeltaPct: rssDeltaPct,
      wallDeltaPct: wallDeltaPct,
      thresholdPct: thresholdPct,
      minSpeedup: minSpeedup,
      alpha: alpha,
      maxRssRegressionPct: maxRssRegressionPct,
      equivalent: equivalent,
      stats: stats,
    };
  }

  function buildCliCommand(res) {
    const rssLimitRatio = (1 + res.maxRssRegressionPct / 100).toFixed(2);
    const args = [
      "oa",
      "evaluate",
      "--metric",
      "pareto",
      "--min-speedup",
      res.minSpeedup.toFixed(3),
      "--alpha",
      String(res.alpha),
      "--max-rss-regression",
      rssLimitRatio,
      "--pairs",
      String(Math.min(res.baselineMs.length, res.candidateMs.length)),
    ];
    if (!res.equivalent) {
      args.push("# fails --equivalence exact (SHA-256 mismatch)");
    }
    return args.join(" ");
  }

  // =========================================================================
  // CSP-safe inline SVG strip/box plot + speedup 95% CI chart (zero inline styles)
  // =========================================================================

  function fmtCoord(n) {
    return Number(n).toFixed(1);
  }

  function escapeXml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function buildPlotSpec(res) {
    const W = 600;
    const H = 216;
    const padL = 88;
    const padR = 24;
    const plotW = W - padL - padR;

    const allSamples = res.baselineMs.concat(res.candidateMs);
    const rawMin = Math.min.apply(null, allSamples);
    const rawMax = Math.max.apply(null, allSamples);
    const span = Math.max(rawMax - rawMin, rawMax * 0.05, 1.0);
    const domMin = Math.max(0, rawMin - span * 0.12);
    const domMax = rawMax + span * 0.12;
    const mapX = function (ms) {
      return padL + ((ms - domMin) / (domMax - domMin)) * plotW;
    };

    const nodes = [];
    const baseY = 48;
    const candY = 92;

    // Top panel title
    nodes.push({
      tag: "text",
      attrs: { x: fmtCoord(padL), y: "18", class: "oa-svg-title" },
      text: "Sample distribution (ms): box = IQR, bar = median, dots = ABBA runs",
    });

    // Vertical gridlines & axis ticks for top panel
    const ticks = 4;
    for (let t = 0; t <= ticks; t++) {
      const val = domMin + ((domMax - domMin) * t) / ticks;
      const x = mapX(val);
      nodes.push({
        tag: "line",
        attrs: {
          x1: fmtCoord(x),
          y1: "28",
          x2: fmtCoord(x),
          y2: "114",
          class: "oa-svg-grid",
        },
      });
      nodes.push({
        tag: "text",
        attrs: {
          x: fmtCoord(x),
          y: "128",
          "text-anchor": "middle",
          class: "oa-svg-tick",
        },
        text: val.toFixed(1),
      });
    }

    function addSeries(label, samples, summary, cy, boxCls, dotCls) {
      nodes.push({
        tag: "text",
        attrs: {
          x: fmtCoord(padL - 10),
          y: fmtCoord(cy + 4),
          "text-anchor": "end",
          class: "oa-svg-label",
        },
        text: label,
      });

      const xMin = mapX(summary.minMs);
      const xMax = mapX(summary.maxMs);
      const xQ1 = mapX(summary.q1Ms);
      const xQ3 = mapX(summary.q3Ms);
      const xMed = mapX(summary.medianMs);

      // Whisker line + caps
      nodes.push({
        tag: "line",
        attrs: { x1: fmtCoord(xMin), y1: fmtCoord(cy), x2: fmtCoord(xMax), y2: fmtCoord(cy), class: "oa-svg-whisker" },
      });
      nodes.push({
        tag: "line",
        attrs: { x1: fmtCoord(xMin), y1: fmtCoord(cy - 6), x2: fmtCoord(xMin), y2: fmtCoord(cy + 6), class: "oa-svg-whisker" },
      });
      nodes.push({
        tag: "line",
        attrs: { x1: fmtCoord(xMax), y1: fmtCoord(cy - 6), x2: fmtCoord(xMax), y2: fmtCoord(cy + 6), class: "oa-svg-whisker" },
      });

      // IQR box
      const boxW = Math.max(2, xQ3 - xQ1);
      nodes.push({
        tag: "rect",
        attrs: {
          x: fmtCoord(xQ1),
          y: fmtCoord(cy - 11),
          width: fmtCoord(boxW),
          height: "22",
          rx: "3",
          class: boxCls,
        },
      });

      // Median vertical marker
      nodes.push({
        tag: "line",
        attrs: {
          x1: fmtCoord(xMed),
          y1: fmtCoord(cy - 13),
          x2: fmtCoord(xMed),
          y2: fmtCoord(cy + 13),
          class: "oa-svg-median",
        },
      });

      // Deterministic jittered strip dots
      for (let i = 0; i < samples.length; i++) {
        const jitter = ((i % 3) - 1) * 5.2;
        nodes.push({
          tag: "circle",
          attrs: {
            cx: fmtCoord(mapX(samples[i])),
            cy: fmtCoord(cy + jitter),
            r: "3.1",
            class: dotCls,
          },
        });
      }
    }

    addSeries("Baseline", res.baselineMs, res.stats.baseline, baseY, "oa-svg-box-base", "oa-svg-dot-base");
    addSeries("Candidate", res.candidateMs, res.stats.candidate, candY, "oa-svg-box-cand", "oa-svg-dot-cand");

    // Divider line
    nodes.push({
      tag: "line",
      attrs: { x1: fmtCoord(padL), y1: "140", x2: fmtCoord(W - padR), y2: "140", class: "oa-svg-divider" },
    });

    // Bottom panel: Speedup ratio + 95% bootstrap CI
    const ciY = 178;
    const ciVals = [0.95, 1.0, res.minSpeedup, res.stats.ci95Low, res.stats.ci95High, res.stats.pairedRatioMedian];
    const ciRawMin = Math.min.apply(null, ciVals);
    const ciRawMax = Math.max.apply(null, ciVals);
    const ciSpan = Math.max(ciRawMax - ciRawMin, 0.16);
    const ciMin = Math.max(0.2, ciRawMin - ciSpan * 0.14);
    const ciMax = ciRawMax + ciSpan * 0.14;
    const mapCiX = function (ratio) {
      return padL + ((ratio - ciMin) / (ciMax - ciMin)) * plotW;
    };

    nodes.push({
      tag: "text",
      attrs: { x: fmtCoord(padL), y: "156", class: "oa-svg-title" },
      text: "Bootstrap 95% CI on speedup (dashed = 1.00x, dotted = " + res.minSpeedup.toFixed(2) + "x threshold)",
    });

    nodes.push({
      tag: "text",
      attrs: {
        x: fmtCoord(padL - 10),
        y: fmtCoord(ciY + 4),
        "text-anchor": "end",
        class: "oa-svg-label",
      },
      text: "Speedup",
    });

    // Reference lines: 1.00x and minSpeedup
    const xOne = mapCiX(1.0);
    const xThresh = mapCiX(res.minSpeedup);
    nodes.push({
      tag: "line",
      attrs: { x1: fmtCoord(xOne), y1: "164", x2: fmtCoord(xOne), y2: "194", class: "oa-svg-ref-one" },
    });
    nodes.push({
      tag: "line",
      attrs: { x1: fmtCoord(xThresh), y1: "164", x2: fmtCoord(xThresh), y2: "194", class: "oa-svg-ref-thresh" },
    });

    // CI interval bar + point estimate
    const xLo = mapCiX(res.stats.ci95Low);
    const xHi = mapCiX(res.stats.ci95High);
    const xPt = mapCiX(res.stats.pairedRatioMedian);
    const ciToneClass =
      res.tone === "ok" ? "oa-svg-ci-ok" : res.tone === "warn" ? "oa-svg-ci-warn" : "oa-svg-ci-block";

    nodes.push({
      tag: "line",
      attrs: { x1: fmtCoord(xLo), y1: fmtCoord(ciY), x2: fmtCoord(xHi), y2: fmtCoord(ciY), class: ciToneClass + " oa-svg-ci-bar" },
    });
    nodes.push({
      tag: "line",
      attrs: { x1: fmtCoord(xLo), y1: fmtCoord(ciY - 6), x2: fmtCoord(xLo), y2: fmtCoord(ciY + 6), class: ciToneClass + " oa-svg-ci-cap" },
    });
    nodes.push({
      tag: "line",
      attrs: { x1: fmtCoord(xHi), y1: fmtCoord(ciY - 6), x2: fmtCoord(xHi), y2: fmtCoord(ciY + 6), class: ciToneClass + " oa-svg-ci-cap" },
    });
    nodes.push({
      tag: "circle",
      attrs: { cx: fmtCoord(xPt), cy: fmtCoord(ciY), r: "4.5", class: ciToneClass + " oa-svg-ci-point" },
    });

    // Bottom ticks
    for (let t = 0; t <= ticks; t++) {
      const val = ciMin + ((ciMax - ciMin) * t) / ticks;
      const x = mapCiX(val);
      nodes.push({
        tag: "text",
        attrs: {
          x: fmtCoord(x),
          y: "209",
          "text-anchor": "middle",
          class: "oa-svg-tick",
        },
        text: val.toFixed(2) + "x",
      });
    }

    const ariaLabel =
      "Baseline median " +
      res.stats.baseline.medianMs.toFixed(1) +
      " ms vs Candidate median " +
      res.stats.candidate.medianMs.toFixed(1) +
      " ms (" +
      res.stats.speedupMedian.toFixed(2) +
      "x, 95% CI " +
      res.stats.ci95Low.toFixed(2) +
      "x to " +
      res.stats.ci95High.toFixed(2) +
      "x, p=" +
      res.stats.mannWhitneyP.toFixed(4) +
      ", verdict " +
      res.verdict +
      ")";

    return {
      viewBox: "0 0 " + W + " " + H,
      ariaLabel: ariaLabel,
      nodes: nodes,
    };
  }

  function renderPlotSvg(res) {
    const spec = buildPlotSpec(res);
    const parts = [
      '<svg xmlns="' +
        SVG_NS +
        '" class="oa-plot-svg" viewBox="' +
        spec.viewBox +
        '" role="img" aria-label="' +
        escapeXml(spec.ariaLabel) +
        '">',
    ];
    spec.nodes.forEach(function (n) {
      let attrStr = "";
      Object.keys(n.attrs).forEach(function (k) {
        attrStr += " " + k + '="' + escapeXml(n.attrs[k]) + '"';
      });
      if (n.text !== undefined) {
        parts.push("<" + n.tag + attrStr + ">" + escapeXml(n.text) + "</" + n.tag + ">");
      } else {
        parts.push("<" + n.tag + attrStr + "/>");
      }
    });
    parts.push("</svg>");
    return parts.join("");
  }

  function mountPlotSvg(container, res) {
    if (!container || typeof document === "undefined") return;
    const spec = buildPlotSpec(res);
    container.textContent = "";
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "oa-plot-svg");
    svg.setAttribute("viewBox", spec.viewBox);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", spec.ariaLabel);
    spec.nodes.forEach(function (n) {
      const el = document.createElementNS(SVG_NS, n.tag);
      Object.keys(n.attrs).forEach(function (k) {
        el.setAttribute(k, n.attrs[k]);
      });
      if (n.text !== undefined) {
        el.textContent = n.text;
      }
      svg.appendChild(el);
    });
    container.appendChild(svg);
  }

  function formatSummaryLine(s) {
    return (
      "median " +
      s.medianMs.toFixed(2) +
      " ms \u00b7 IQR " +
      s.iqrMs.toFixed(2) +
      " ms \u00b7 mean " +
      s.meanMs.toFixed(2) +
      " ms \u00b7 CV " +
      s.cvPct.toFixed(1) +
      "% (n=" +
      s.count +
      ")"
    );
  }

  // =========================================================================
  // Suite Budgets Simulator (oa suite oa.toml, rules OA001..OA005)
  // Direct port of oa/src/suite.rs
  // =========================================================================

  const SUITE_SARIF_RULES = [
    {
      id: "OA001",
      name: "WallTimeRegression",
      shortDescription: "Statistically significant wall-time performance regression",
      tags: ["performance", "regression"],
    },
    {
      id: "OA002",
      name: "PeakRssRegression",
      shortDescription: "Peak RSS memory regression exceeded threshold",
      tags: ["performance", "memory", "regression"],
    },
    {
      id: "OA003",
      name: "EquivalenceMismatch",
      shortDescription: "Behavioral equivalence check failed (stdout SHA-256 mismatch)",
      tags: ["correctness", "equivalence"],
    },
    {
      id: "OA004",
      name: "CheatGuardViolation",
      shortDescription: "Cheat Guard or benchmark execution integrity failure",
      tags: ["integrity", "cheat-guard"],
    },
    {
      id: "OA005",
      name: "BudgetExceeded",
      shortDescription: "Absolute wall-time or peak RSS performance budget exceeded",
      tags: ["performance", "budget"],
    },
  ];

  const SUITE_PRESETS = [
    {
      id: "suite-all-pass",
      label: "All Pass",
      note: "All 3 benchmarks meet wall/RSS budgets and improve or hold steady (PASS, exit 0)",
      configPath: "oa.toml",
      defaultTag: "",
      defaultFilter: "",
      toml: [
        "[defaults]",
        "runs = 11",
        "warmup = 2",
        'metric = "pareto"',
        "threshold = 3.0",
        "alpha = 0.01",
        "check_output = true",
        "",
        "[[bench]]",
        'name = "json_to_toml"',
        'baseline = "./base/convto to fixtures/big.json toml"',
        'candidate = "./cand/convto to fixtures/big.json toml"',
        'tags = ["ci", "fast", "data"]',
        "max_wall_ms = 25.0",
        "max_rss_kib = 32768",
        "base_ms = 28.4",
        "cand_ms = 18.25",
        "base_rss_kib = 24800",
        "cand_rss_kib = 21200",
        "",
        "[[bench]]",
        'name = "csv_stream_50k"',
        'baseline = "./base/convto to fixtures/50k.csv json"',
        'candidate = "./cand/convto to fixtures/50k.csv json"',
        'tags = ["ci", "memory", "data"]',
        "max_wall_ms = 35.0",
        "max_rss_kib = 28000",
        "base_ms = 62.98",
        "cand_ms = 28.87",
        "base_rss_kib = 66104",
        "cand_rss_kib = 23000",
        "",
        "[[bench]]",
        'name = "info_probe_1k"',
        'baseline = "./base/convto info -r --json fixtures/imgs"',
        'candidate = "./cand/convto info -r --json fixtures/imgs"',
        'tags = ["ci", "fast", "io"]',
        "max_wall_ms = 25.0",
        "max_rss_kib = 24576",
        "base_ms = 19.60",
        "cand_ms = 19.36",
        "base_rss_kib = 18200",
        "cand_rss_kib = 18120",
      ].join("\n"),
    },
    {
      id: "suite-wall-budget",
      label: "Wall Budget Breach (OA005)",
      note: "yaml_parse finishes at 28.40 ms, breaching max_wall_ms = 22.0 ms (FAIL, OA005)",
      configPath: "oa.toml",
      defaultTag: "",
      defaultFilter: "",
      toml: [
        "[defaults]",
        "runs = 11",
        "warmup = 2",
        'metric = "pareto"',
        "threshold = 3.0",
        "check_output = true",
        "",
        "[[bench]]",
        'name = "json_to_toml"',
        'candidate = "./cand/convto to fixtures/big.json toml"',
        'tags = ["ci", "fast"]',
        "max_wall_ms = 25.0",
        "max_rss_kib = 32768",
        "base_ms = 19.1",
        "cand_ms = 18.25",
        "base_rss_kib = 21500",
        "cand_rss_kib = 21200",
        "",
        "[[bench]]",
        'name = "yaml_parse"',
        'candidate = "./cand/convto to fixtures/config.yaml json"',
        'tags = ["ci", "parser"]',
        "max_wall_ms = 22.0",
        "max_rss_kib = 32768",
        "base_ms = 27.9",
        "cand_ms = 28.4",
        "base_rss_kib = 24900",
        "cand_rss_kib = 25100",
        "",
        "[[bench]]",
        'name = "csv_stream_50k"',
        'candidate = "./cand/convto to fixtures/50k.csv json"',
        'tags = ["ci", "memory"]',
        "max_wall_ms = 35.0",
        "max_rss_kib = 28000",
        "base_ms = 30.2",
        "cand_ms = 28.87",
        "base_rss_kib = 23400",
        "cand_rss_kib = 23000",
      ].join("\n"),
    },
    {
      id: "suite-rss-tags",
      label: "RSS Regression + Tag Filter",
      note: "bulk_index breaches both RSS regression (OA002) and max_rss_kib (OA005); filter --tag fast to isolate passing CI tier",
      configPath: "oa.toml",
      defaultTag: "",
      defaultFilter: "",
      toml: [
        "[defaults]",
        "runs = 10",
        "warmup = 2",
        'metric = "pareto"',
        "threshold = 5.0",
        "check_output = true",
        "",
        "[[bench]]",
        'name = "elf_scan_text"',
        'candidate = "./cand/bincompat scan /usr/bin"',
        'tags = ["ci", "fast"]',
        "max_wall_ms = 60.0",
        "max_rss_kib = 65536",
        "base_ms = 52.4",
        "cand_ms = 46.74",
        "base_rss_kib = 51200",
        "cand_rss_kib = 47480",
        "",
        "[[bench]]",
        'name = "isa_decode_avx512"',
        'candidate = "./cand/isa-audit scan libLLVM.so"',
        'tags = ["ci", "fast"]',
        "max_wall_ms = 45.0",
        "max_rss_kib = 110000",
        "base_ms = 36.1",
        "cand_ms = 34.93",
        "base_rss_kib = 101000",
        "cand_rss_kib = 99104",
        "",
        "[[bench]]",
        'name = "bulk_index"',
        'candidate = "./cand/indexer --all"',
        'tags = ["ci", "memory"]',
        "max_wall_ms = 90.0",
        "max_rss_kib = 81920",
        "base_ms = 74.5",
        "cand_ms = 68.2",
        "base_rss_kib = 64000",
        "cand_rss_kib = 98400",
      ].join("\n"),
    },
  ];

  function shellQuoteOa(arg) {
    const s = String(arg || "");
    if (/^[A-Za-z0-9_./:=+-]+$/.test(s)) return s;
    return "'" + s.replace(/'/g, "'\\''") + "'";
  }

  function globMatch(pattern, text) {
    const p = Array.from(String(pattern || ""));
    const t = Array.from(String(text || ""));
    let pi = 0;
    let ti = 0;
    let starPi = -1;
    let starTi = 0;
    while (ti < t.length) {
      if (pi < p.length && (p[pi] === "?" || p[pi] === t[ti])) {
        pi += 1;
        ti += 1;
      } else if (pi < p.length && p[pi] === "*") {
        starPi = pi;
        pi += 1;
        starTi = ti;
      } else if (starPi !== -1) {
        pi = starPi + 1;
        starTi += 1;
        ti = starTi;
      } else {
        return false;
      }
    }
    while (pi < p.length && p[pi] === "*") pi += 1;
    return pi === p.length;
  }

  function stripTomlComment(line) {
    let inBasic = false;
    let inLiteral = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inBasic) {
        if (ch === "\\") {
          i += 1;
          continue;
        }
        if (ch === '"') inBasic = false;
      } else if (inLiteral) {
        if (ch === "'") inLiteral = false;
      } else if (ch === '"') {
        inBasic = true;
      } else if (ch === "'") {
        inLiteral = true;
      } else if (ch === "#") {
        return line.slice(0, i);
      }
    }
    return line;
  }

  function parseTomlAtom(raw, lineNo) {
    const s = String(raw || "").trim();
    if (!s) return { error: "line " + lineNo + ": missing value" };
    if (s.startsWith('"')) {
      if (!s.endsWith('"') || s.length < 2) {
        return { error: "line " + lineNo + ": unterminated double-quoted string" };
      }
      try {
        return { value: JSON.parse(s) };
      } catch (_e) {
        return { error: "line " + lineNo + ": invalid string escape" };
      }
    }
    if (s.startsWith("'")) {
      if (!s.endsWith("'") || s.length < 2) {
        return { error: "line " + lineNo + ": unterminated single-quoted string" };
      }
      return { value: s.slice(1, -1) };
    }
    if (s === "true") return { value: true };
    if (s === "false") return { value: false };
    if (s.startsWith("[")) {
      if (!s.endsWith("]")) {
        return { error: "line " + lineNo + ": unterminated array" };
      }
      const inner = s.slice(1, -1).trim();
      if (!inner) return { value: [] };
      const items = [];
      let cur = "";
      let inBasic = false;
      let inLiteral = false;
      for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (inBasic) {
          cur += ch;
          if (ch === "\\" && i + 1 < inner.length) {
            cur += inner[i + 1];
            i += 1;
          } else if (ch === '"') {
            inBasic = false;
          }
        } else if (inLiteral) {
          cur += ch;
          if (ch === "'") inLiteral = false;
        } else if (ch === '"') {
          inBasic = true;
          cur += ch;
        } else if (ch === "'") {
          inLiteral = true;
          cur += ch;
        } else if (ch === ",") {
          if (cur.trim()) {
            const parsed = parseTomlAtom(cur, lineNo);
            if (parsed.error) return parsed;
            items.push(parsed.value);
          }
          cur = "";
        } else {
          cur += ch;
        }
      }
      if (cur.trim()) {
        const parsed = parseTomlAtom(cur, lineNo);
        if (parsed.error) return parsed;
        items.push(parsed.value);
      }
      return { value: items };
    }
    const cleanNum = s.replace(/_/g, "");
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(cleanNum)) {
      const n = Number(cleanNum);
      if (Number.isFinite(n)) return { value: n };
    }
    return { error: "line " + lineNo + ": unsupported TOML value '" + s.slice(0, 28) + "'" };
  }

  function parseSuiteToml(text) {
    const defaults = {
      runs: 10,
      warmup: 2,
      metric: "wall",
      threshold: 5.0,
      alpha: 0.01,
      check_output: true,
      fail_on_regression: true,
    };
    const benches = [];
    let section = null;
    const lines = String(text || "").split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const lineNo = i + 1;
      const clean = stripTomlComment(lines[i]).trim();
      if (!clean) continue;

      if (clean === "[defaults]") {
        section = { kind: "defaults" };
        continue;
      }
      if (clean === "[[bench]]") {
        const bench = {
          name: "",
          baseline: null,
          candidate: "",
          runs: null,
          warmup: null,
          metric: null,
          threshold: null,
          alpha: null,
          check_output: null,
          fail_on_regression: null,
          max_wall_ms: null,
          max_rss_kib: null,
          tags: [],
          base_ms: null,
          cand_ms: null,
          base_rss_kib: null,
          cand_rss_kib: null,
          outputs_identical: true,
        };
        benches.push(bench);
        section = { kind: "bench", target: bench };
        continue;
      }
      if (clean.startsWith("[")) {
        return { error: "line " + lineNo + ": unknown section " + clean + " (expected [defaults] or [[bench]])" };
      }

      const eqIdx = clean.indexOf("=");
      if (eqIdx === -1) {
        return { error: "line " + lineNo + ": expected key = value assignment" };
      }
      const key = clean.slice(0, eqIdx).trim();
      const valRaw = clean.slice(eqIdx + 1).trim();
      if (!/^[A-Za-z0-9_-]+$/.test(key)) {
        return { error: "line " + lineNo + ": invalid key '" + key + "'" };
      }
      const parsed = parseTomlAtom(valRaw, lineNo);
      if (parsed.error) return parsed;
      const val = parsed.value;

      if (!section) {
        return { error: "line " + lineNo + ": key '" + key + "' must appear inside [defaults] or [[bench]]" };
      }

      if (section.kind === "defaults") {
        if (key === "metric") {
          const m = String(val).toLowerCase();
          if (m !== "wall" && m !== "rss" && m !== "pareto") {
            return { error: "line " + lineNo + ": invalid metric '" + val + "' (expected wall, rss, or pareto)" };
          }
          defaults.metric = m;
        } else if (
          key === "runs" ||
          key === "warmup" ||
          key === "threshold" ||
          key === "alpha"
        ) {
          if (typeof val !== "number" || val < 0) {
            return { error: "line " + lineNo + ": '" + key + "' must be a non-negative number" };
          }
          defaults[key] = val;
        } else if (key === "check_output" || key === "fail_on_regression") {
          if (typeof val !== "boolean") {
            return { error: "line " + lineNo + ": '" + key + "' must be true or false" };
          }
          defaults[key] = val;
        }
      } else {
        const b = section.target;
        if (key === "name" || key === "baseline" || key === "candidate") {
          b[key] = String(val);
        } else if (key === "metric") {
          const m = String(val).toLowerCase();
          if (m !== "wall" && m !== "rss" && m !== "pareto") {
            return { error: "line " + lineNo + ": invalid metric '" + val + "'" };
          }
          b.metric = m;
        } else if (key === "tags") {
          if (!Array.isArray(val)) {
            return { error: "line " + lineNo + ": 'tags' must be an array of strings" };
          }
          b.tags = val.map(String);
        } else if (key === "check_output" || key === "fail_on_regression" || key === "outputs_identical") {
          if (typeof val !== "boolean") {
            return { error: "line " + lineNo + ": '" + key + "' must be boolean" };
          }
          b[key] = val;
        } else if (
          key === "runs" ||
          key === "warmup" ||
          key === "threshold" ||
          key === "alpha" ||
          key === "max_wall_ms" ||
          key === "max_rss_kib" ||
          key === "base_ms" ||
          key === "cand_ms" ||
          key === "base_rss_kib" ||
          key === "cand_rss_kib"
        ) {
          if (typeof val !== "number" || val < 0) {
            return { error: "line " + lineNo + ": '" + key + "' must be a non-negative number" };
          }
          b[key] = val;
        }
      }
    }

    if (!benches.length) {
      return { error: "oa.toml must define at least one [[bench]] entry" };
    }
    const seenNames = new Set();
    for (let i = 0; i < benches.length; i++) {
      if (!benches[i].name) {
        return { error: "bench #" + (i + 1) + " is missing a required 'name' field" };
      }
      if (seenNames.has(benches[i].name)) {
        return { error: "duplicate [[bench]] name '" + benches[i].name + "'" };
      }
      seenNames.add(benches[i].name);
    }

    return { error: null, defaults: defaults, benches: benches };
  }

  function parseFilterTokens(raw) {
    if (Array.isArray(raw)) {
      return raw.map(function (s) { return String(s || "").trim(); }).filter(Boolean);
    }
    return String(raw || "")
      .split(/[\s,]+/)
      .map(function (s) { return s.trim(); })
      .filter(Boolean);
  }

  function benchMatchesFilters(bench, filters, tags) {
    if (filters.length) {
      const hit = filters.some(function (f) {
        if (f.indexOf("*") !== -1 || f.indexOf("?") !== -1) {
          return globMatch(f, bench.name);
        }
        return bench.name === f || bench.name.indexOf(f) !== -1;
      });
      if (!hit) return false;
    }
    if (tags.length) {
      const bTags = bench.tags || [];
      const hit = tags.some(function (t) {
        return bTags.indexOf(t) !== -1;
      });
      if (!hit) return false;
    }
    return true;
  }

  function evaluateSuite(input, opts) {
    const o = opts || {};
    const parsed = typeof input === "string" ? parseSuiteToml(input) : input;
    if (!parsed || parsed.error) {
      return { error: (parsed && parsed.error) || "Invalid oa.toml input" };
    }

    const configPath = o.configPath || "oa.toml";
    const filters = parseFilterTokens(o.filter !== undefined ? o.filter : o.filters);
    const tags = parseFilterTokens(o.tag !== undefined ? o.tag : o.tags);
    const defaults = parsed.defaults;
    const totalBenches = parsed.benches.length;
    const selected = parsed.benches.filter(function (b) {
      return benchMatchesFilters(b, filters, tags);
    });
    if (!selected.length) {
      return {
        error:
          "No benchmarks matched" +
          (tags.length ? " --tag " + tags.join(",") : "") +
          (filters.length ? " --filter " + filters.join(",") : "") +
          " in " +
          configPath +
          ".",
      };
    }

    let improvedCount = 0;
    let passedCount = 0;
    let regressedCount = 0;
    let budgetExceededCount = 0;
    let outputMismatchCount = 0;
    const sarifRuleSet = new Set();

    const results = selected.map(function (b) {
      const metric = b.metric || defaults.metric || "wall";
      const threshold = b.threshold !== null ? b.threshold : defaults.threshold;
      const alpha = b.alpha !== null ? b.alpha : defaults.alpha;
      const runs = b.runs !== null ? b.runs : defaults.runs;
      const warmup = b.warmup !== null ? b.warmup : defaults.warmup;
      const checkOutput = b.check_output !== null ? b.check_output : defaults.check_output;
      const failOnReg =
        b.fail_on_regression !== null ? b.fail_on_regression : defaults.fail_on_regression;

      const baseMs = b.base_ms !== null ? b.base_ms : b.cand_ms !== null ? b.cand_ms : 20.0;
      const candMs = b.cand_ms !== null ? b.cand_ms : baseMs;
      const baseRss = b.base_rss_kib !== null ? b.base_rss_kib : b.cand_rss_kib !== null ? b.cand_rss_kib : 24000;
      const candRss = b.cand_rss_kib !== null ? b.cand_rss_kib : baseRss;
      const speedupRatio = safeRatio(baseMs, candMs);
      const wallDeltaPct = (safeRatio(candMs, baseMs) - 1.0) * 100.0;
      const rssDeltaPct = (safeRatio(candRss, baseRss) - 1.0) * 100.0;

      const outputMismatch = Boolean(checkOutput && b.outputs_identical === false);
      const wallBudgetExceeded = b.max_wall_ms !== null && candMs > b.max_wall_ms + 1e-9;
      const rssBudgetExceeded = b.max_rss_kib !== null && candRss > b.max_rss_kib;
      const wallRegressed = failOnReg && (metric === "wall" || metric === "pareto") && wallDeltaPct > threshold + 1e-9;
      const rssRegressed = failOnReg && (metric === "rss" || metric === "pareto") && rssDeltaPct > threshold + 1e-9;

      const failureReasons = [];
      const rules = [];
      if (outputMismatch) {
        rules.push("OA003");
        sarifRuleSet.add("OA003");
        failureReasons.push("stdout SHA-256 mismatch");
      }
      if (wallBudgetExceeded) {
        rules.push("OA005");
        sarifRuleSet.add("OA005");
        failureReasons.push(
          "wall " + candMs.toFixed(2) + " ms > max_wall_ms " + b.max_wall_ms.toFixed(2) + " ms"
        );
      }
      if (rssBudgetExceeded) {
        if (rules.indexOf("OA005") === -1) rules.push("OA005");
        sarifRuleSet.add("OA005");
        failureReasons.push("RSS " + Math.round(candRss) + " KiB > max_rss_kib " + Math.round(b.max_rss_kib) + " KiB");
      }
      if (wallRegressed) {
        rules.push("OA001");
        sarifRuleSet.add("OA001");
        failureReasons.push("wall regression +" + wallDeltaPct.toFixed(1) + "% (threshold " + threshold.toFixed(1) + "%)");
      }
      if (rssRegressed) {
        rules.push("OA002");
        sarifRuleSet.add("OA002");
        failureReasons.push("RSS regression +" + rssDeltaPct.toFixed(1) + "% (threshold " + threshold.toFixed(1) + "%)");
      }

      let status;
      let label;
      let tone;
      if (outputMismatch) {
        status = "output_mismatch";
        label = "MISMATCH";
        tone = "block";
        outputMismatchCount += 1;
      } else if (wallBudgetExceeded || rssBudgetExceeded) {
        status = "budget_exceeded";
        label = "BUDGET";
        tone = "block";
        budgetExceededCount += 1;
      } else if (wallRegressed || rssRegressed) {
        status = "regressed";
        label = "REGRESSED";
        tone = "block";
        regressedCount += 1;
      } else if (
        wallDeltaPct <= -threshold ||
        (metric === "rss" && rssDeltaPct <= -threshold)
      ) {
        status = "improved";
        label = "IMPROVED";
        tone = "ok";
        improvedCount += 1;
      } else {
        status = "passed";
        label = "PASSED";
        tone = "ok";
        passedCount += 1;
      }

      return {
        name: b.name,
        status: status,
        label: label,
        tone: tone,
        passed: failureReasons.length === 0,
        metric: metric,
        runs: runs,
        warmup: warmup,
        threshold: threshold,
        alpha: alpha,
        checkOutput: checkOutput,
        tags: b.tags.slice(),
        maxWallMs: b.max_wall_ms,
        maxRssKib: b.max_rss_kib,
        baselineMedianMs: baseMs,
        candidateMedianMs: candMs,
        wallDeltaPct: wallDeltaPct,
        speedupRatio: speedupRatio,
        baselinePeakRssKib: Math.round(baseRss),
        candidatePeakRssKib: Math.round(candRss),
        rssDeltaPct: rssDeltaPct,
        outputsIdentical: !outputMismatch,
        wallRegressed: wallRegressed,
        rssRegressed: rssRegressed,
        wallBudgetExceeded: wallBudgetExceeded,
        rssBudgetExceeded: rssBudgetExceeded,
        outputMismatch: outputMismatch,
        rules: rules,
        failureReasons: failureReasons,
      };
    });

    const passed = results.every(function (r) { return r.passed; });
    return {
      error: null,
      configPath: configPath,
      filters: filters,
      tags: tags,
      passed: passed,
      exitCode: passed ? 0 : 1,
      totalBenches: totalBenches,
      selectedBenches: selected.length,
      improvedCount: improvedCount,
      passedCount: passedCount,
      regressedCount: regressedCount,
      budgetExceededCount: budgetExceededCount,
      outputMismatchCount: outputMismatchCount,
      sarifRuleIds: Array.from(sarifRuleSet).sort(),
      results: results,
    };
  }

  function buildSuiteCliCommand(res, format) {
    const args = ["oa", "suite", shellQuoteOa(res.configPath || "oa.toml")];
    (res.tags || []).forEach(function (t) {
      args.push("--tag", shellQuoteOa(t));
    });
    (res.filters || []).forEach(function (f) {
      args.push("--filter", shellQuoteOa(f));
    });
    if (format === "json" || format === "sarif") {
      args.push("--format", format);
    }
    return args.join(" ");
  }

  function renderSuiteText(res) {
    const lines = [];
    lines.push(
      "oa suite [" +
        (res.passed ? "PASS" : "FAIL") +
        "] " +
        res.configPath +
        " (" +
        res.selectedBenches +
        "/" +
        res.totalBenches +
        " benchmarks selected)"
    );
    lines.push(
      "Summary: " +
        res.improvedCount +
        " improved | " +
        res.passedCount +
        " passed | " +
        res.budgetExceededCount +
        " budget | " +
        res.regressedCount +
        " regressed | " +
        res.outputMismatchCount +
        " mismatch"
    );
    lines.push("");
    const nameW = Math.max.apply(
      null,
      [10].concat(res.results.map(function (r) { return r.name.length; }))
    );
    lines.push(
      "BENCHMARK".padEnd(nameW) +
        "  STATUS     WALL (ms)         RSS (KiB)         RULES"
    );
    res.results.forEach(function (r) {
      const wallStr =
        r.candidateMedianMs.toFixed(2) +
        (r.maxWallMs !== null ? "/" + r.maxWallMs.toFixed(1) : "");
      const rssStr =
        String(r.candidatePeakRssKib) +
        (r.maxRssKib !== null ? "/" + Math.round(r.maxRssKib) : "");
      const rulesStr = r.rules.length ? r.rules.join(",") : "-";
      lines.push(
        r.name.padEnd(nameW) +
          "  " +
          r.label.padEnd(9) +
          "  " +
          wallStr.padEnd(16) +
          "  " +
          rssStr.padEnd(16) +
          "  " +
          rulesStr
      );
    });
    const failed = res.results.filter(function (r) { return !r.passed; });
    if (failed.length) {
      lines.push("");
      lines.push("Failures:");
      failed.forEach(function (r) {
        lines.push("  - " + r.name + " [" + r.rules.join(", ") + "]: " + r.failureReasons.join("; "));
      });
    }
    return lines.join("\n");
  }

  function renderSuiteJson(res) {
    return JSON.stringify(
      {
        config_path: res.configPath,
        passed: res.passed,
        exit_code: res.exitCode,
        total_benches: res.totalBenches,
        selected_benches: res.selectedBenches,
        improved_count: res.improvedCount,
        passed_count: res.passedCount,
        regressed_count: res.regressedCount,
        budget_exceeded_count: res.budgetExceededCount,
        output_mismatch_count: res.outputMismatchCount,
        results: res.results.map(function (r) {
          return {
            name: r.name,
            status: r.status,
            passed: r.passed,
            metric: r.metric,
            tags: r.tags,
            baseline_median_ms: r.baselineMedianMs,
            candidate_median_ms: r.candidateMedianMs,
            max_wall_ms: r.maxWallMs,
            wall_delta_pct: Number(r.wallDeltaPct.toFixed(2)),
            speedup_ratio: Number(r.speedupRatio.toFixed(3)),
            baseline_peak_rss_kib: r.baselinePeakRssKib,
            candidate_peak_rss_kib: r.candidatePeakRssKib,
            max_rss_kib: r.maxRssKib,
            rss_delta_pct: Number(r.rssDeltaPct.toFixed(2)),
            wall_budget_exceeded: r.wallBudgetExceeded,
            rss_budget_exceeded: r.rssBudgetExceeded,
            wall_regressed: r.wallRegressed,
            rss_regressed: r.rssRegressed,
            output_mismatch: r.outputMismatch,
            failure_reasons: r.failureReasons,
          };
        }),
      },
      null,
      2
    );
  }

  function renderSuiteSarif(res) {
    const uri = res.configPath || "oa.toml";
    const sarifResults = [];
    const pushFinding = function (ruleId, r, text) {
      sarifResults.push({
        ruleId: ruleId,
        level: "error",
        message: { text: text },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: uri },
            },
          },
        ],
        properties: {
          benchmark: r.name,
          status: r.status,
          metric: r.metric,
          baseline_median_ms: r.baselineMedianMs,
          candidate_median_ms: r.candidateMedianMs,
          candidate_peak_rss_kib: r.candidatePeakRssKib,
          max_wall_ms: r.maxWallMs,
          max_rss_kib: r.maxRssKib,
        },
      });
    };

    res.results.forEach(function (r) {
      if (r.outputMismatch) {
        pushFinding("OA003", r, "Benchmark '" + r.name + "' failed stdout SHA-256 equivalence check.");
      }
      if (r.wallBudgetExceeded) {
        pushFinding(
          "OA005",
          r,
          "Benchmark '" +
            r.name +
            "' exceeded max_wall_ms budget: candidate " +
            r.candidateMedianMs.toFixed(2) +
            " ms > " +
            r.maxWallMs.toFixed(2) +
            " ms."
        );
      }
      if (r.rssBudgetExceeded) {
        pushFinding(
          "OA005",
          r,
          "Benchmark '" +
            r.name +
            "' exceeded max_rss_kib budget: candidate " +
            r.candidatePeakRssKib +
            " KiB > " +
            Math.round(r.maxRssKib) +
            " KiB."
        );
      }
      if (r.wallRegressed) {
        pushFinding(
          "OA001",
          r,
          "Benchmark '" +
            r.name +
            "' regressed in wall time (" +
            r.baselineMedianMs.toFixed(2) +
            " ms -> " +
            r.candidateMedianMs.toFixed(2) +
            " ms, +" +
            r.wallDeltaPct.toFixed(1) +
            "%)."
        );
      }
      if (r.rssRegressed) {
        pushFinding(
          "OA002",
          r,
          "Benchmark '" +
            r.name +
            "' regressed in Peak RSS (" +
            r.baselinePeakRssKib +
            " KiB -> " +
            r.candidatePeakRssKib +
            " KiB, +" +
            r.rssDeltaPct.toFixed(1) +
            "%)."
        );
      }
    });

    return JSON.stringify(
      {
        $schema: "https://json.schemastore.org/sarif-2.1.0.json",
        version: "2.1.0",
        runs: [
          {
            tool: {
              driver: {
                name: "oa",
                informationUri: "https://github.com/alexander-src/oa",
                rules: SUITE_SARIF_RULES.map(function (rule) {
                  return {
                    id: rule.id,
                    name: rule.name,
                    shortDescription: { text: rule.shortDescription },
                    defaultConfiguration: { level: "error" },
                    properties: { tags: rule.tags },
                  };
                }),
              },
            },
            invocations: [{ executionSuccessful: true }],
            results: sarifResults,
          },
        ],
      },
      null,
      2
    );
  }

  // =========================================================================
  // Profile Diff Simulator (oa profile-diff before.folded after.folded)
  // Direct 1:1 port of oa/src/profile_diff.rs
  // =========================================================================

  const PROFILE_DIFF_PRESETS = [
    {
      id: "pdiff-parser-fix",
      label: "O(N^2) Parser Fix (convto#21)",
      note: "Eliminates quadratic JsonParser::parse_string and ObjectBuilder::insert hotspots; remaining I/O share rises proportionally",
      baseLabel: "before.folded",
      candLabel: "after.folded",
      inclusive: false,
      minDeltaPp: 0.5,
      baseFolded: [
        "main;convert_data;JsonParser::parse_value;JsonParser::parse_string 540",
        "main;convert_data;JsonParser::parse_value;ObjectBuilder::insert 210",
        "main;convert_data;emit_toml;OutBuf::write_str 140",
        "main;convert_data;emit_toml;escape_toml_key 65",
        "main;fs::read_to_string 45",
      ].join("\n"),
      candFolded: [
        "main;convert_data;JsonParser::parse_value;JsonParser::parse_string 52",
        "main;convert_data;JsonParser::parse_value;ObjectBuilder::insert 24",
        "main;convert_data;emit_toml;OutBuf::write_str 138",
        "main;convert_data;emit_toml;escape_toml_key 46",
        "main;fs::read_to_string 40",
      ].join("\n"),
    },
    {
      id: "pdiff-regression",
      label: "New Regression Hotspot",
      note: "Introduces a regressed regex::dfa::compile hotspot (+28pp) and a new alloc::vec::grow leaf",
      baseLabel: "main.folded",
      candLabel: "pr.folded",
      inclusive: false,
      minDeltaPp: 0.5,
      baseFolded: [
        "main;scan_dir;match_syntax;regex::dfa::compile 90",
        "main;scan_dir;render_lines;BufWriter::write_all 420",
        "main;scan_dir;read_chunk 310",
        "main;scan_dir;strip_ansi 180",
      ].join("\n"),
      candFolded: [
        "main;scan_dir;match_syntax;regex::dfa::compile 480",
        "main;scan_dir;match_syntax;alloc::vec::grow 120",
        "main;scan_dir;render_lines;BufWriter::write_all 360",
        "main;scan_dir;read_chunk 240",
        "main;scan_dir;strip_ansi 100",
      ].join("\n"),
    },
    {
      id: "pdiff-recursive",
      label: "Recursive Stack (Self vs Inclusive)",
      note: "Toggle --inclusive to verify recursive eval_expr frames deduplicate per stack without exceeding 100%",
      baseLabel: "rec_base.folded",
      candLabel: "rec_cand.folded",
      inclusive: true,
      minDeltaPp: 0.5,
      baseFolded: [
        "main;eval_expr;eval_expr;eval_expr;eval_leaf 600",
        "main;eval_expr;hash_lookup 250",
        "main;format_output 150",
      ].join("\n"),
      candFolded: [
        "main;eval_expr;eval_expr;eval_leaf 220",
        "main;eval_expr;hash_lookup 180",
        "main;format_output 200",
      ].join("\n"),
    },
  ];

  function parseFoldedStacks(raw, label) {
    const lbl = label || "profile.folded";
    const lines = String(raw || "").split(/\r?\n/);
    const functions = {};
    let totalSamples = 0;
    let parsedLines = 0;

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx].trim();
      if (!line || line.startsWith("#")) continue;
      const m = line.match(/^([\s\S]*?)\s+(\S+)$/);
      if (!m) {
        return {
          error:
            "invalid folded stack line " +
            (idx + 1) +
            " in '" +
            lbl +
            "': expected '<frame1>;<frame2> <count>'",
        };
      }
      const stackPart = m[1].trim();
      const countPart = m[2].trim();
      const count = Number(countPart);
      if (!stackPart || !Number.isFinite(count) || count < 0) {
        return {
          error: "invalid sample count '" + countPart + "' on line " + (idx + 1) + " in '" + lbl + "'",
        };
      }
      const frames = stackPart
        .split(";")
        .map(function (f) { return f.trim(); })
        .filter(Boolean);
      if (!frames.length) {
        return { error: "empty stack frame list on line " + (idx + 1) + " in '" + lbl + "'" };
      }

      parsedLines += 1;
      if (count === 0) continue;
      totalSamples += count;

      const leaf = frames[frames.length - 1];
      if (!functions[leaf]) {
        functions[leaf] = { function: leaf, selfSamples: 0, inclusiveSamples: 0 };
      }
      functions[leaf].selfSamples += count;

      // Deduplicate frames within a single stack so recursive stacks never exceed 100% inclusive.
      const seen = new Set();
      for (let i = 0; i < frames.length; i++) {
        const frame = frames[i];
        if (!seen.has(frame)) {
          seen.add(frame);
          if (!functions[frame]) {
            functions[frame] = { function: frame, selfSamples: 0, inclusiveSamples: 0 };
          }
          functions[frame].inclusiveSamples += count;
        }
      }
    }

    if (parsedLines === 0 || totalSamples <= 0) {
      return {
        error: "no valid folded stack samples found in '" + lbl + "' (expected '<frame1>;<frame2> <count>')",
      };
    }

    return {
      error: null,
      label: lbl,
      format: "folded_stacks",
      unit: "samples",
      totalSamples: totalSamples,
      functions: functions,
    };
  }

  function clampPct(v) {
    if (!Number.isFinite(v)) return 0;
    return Math.max(0, Math.min(100, v));
  }

  function compareProfiles(baseRaw, candRaw, opts) {
    const o = opts || {};
    const baseLabel = o.baseLabel || "before.folded";
    const candLabel = o.candLabel || "after.folded";
    const top = Number.isInteger(Number(o.top)) && Number(o.top) > 0 ? Number(o.top) : 12;
    const minDeltaPp =
      Number.isFinite(Number(o.minDeltaPp)) && Number(o.minDeltaPp) >= 0 ? Number(o.minDeltaPp) : 0.5;
    const inclusive = Boolean(o.inclusive);

    const base = typeof baseRaw === "string" ? parseFoldedStacks(baseRaw, baseLabel) : baseRaw;
    if (!base || base.error) return { error: (base && base.error) || "Invalid baseline profile" };
    const cand = typeof candRaw === "string" ? parseFoldedStacks(candRaw, candLabel) : candRaw;
    if (!cand || cand.error) return { error: (cand && cand.error) || "Invalid candidate profile" };

    const allKeysSet = new Set(Object.keys(base.functions).concat(Object.keys(cand.functions)));
    const allKeys = Array.from(allKeysSet).sort();
    const eps = minDeltaPp > 0 ? minDeltaPp : 1e-9;

    let regressedCount = 0;
    let improvedCount = 0;
    let addedCount = 0;
    let removedCount = 0;
    let unchangedCount = 0;
    const entries = [];

    allKeys.forEach(function (key) {
      const b = base.functions[key];
      const c = cand.functions[key];
      const baseSelfSamples = b ? b.selfSamples : 0;
      const candSelfSamples = c ? c.selfSamples : 0;
      const baseSelfPct = base.totalSamples > 0 ? clampPct((baseSelfSamples / base.totalSamples) * 100) : 0;
      const candSelfPct = cand.totalSamples > 0 ? clampPct((candSelfSamples / cand.totalSamples) * 100) : 0;
      const selfDeltaPp = candSelfPct - baseSelfPct;

      const baseInclSamples = b ? b.inclusiveSamples : 0;
      const candInclSamples = c ? c.inclusiveSamples : 0;
      const baseInclPct = base.totalSamples > 0 ? clampPct((baseInclSamples / base.totalSamples) * 100) : 0;
      const candInclPct = cand.totalSamples > 0 ? clampPct((candInclSamples / cand.totalSamples) * 100) : 0;
      const inclDeltaPp = candInclPct - baseInclPct;

      const baseSamples = inclusive ? baseInclSamples : baseSelfSamples;
      const candSamples = inclusive ? candInclSamples : candSelfSamples;
      const basePct = inclusive ? baseInclPct : baseSelfPct;
      const candPct = inclusive ? candInclPct : candSelfPct;
      const deltaPp = inclusive ? inclDeltaPp : selfDeltaPp;
      const deltaSamples = candSamples - baseSamples;

      const activeInBase = Boolean(b && (baseSamples > 0 || basePct > 0));
      const activeInCand = Boolean(c && (candSamples > 0 || candPct > 0));

      let status;
      let statusLabel;
      if (!activeInBase && activeInCand) {
        status = "added";
        statusLabel = "ADDED";
        addedCount += 1;
      } else if (activeInBase && !activeInCand) {
        status = "removed";
        statusLabel = "REMOVED";
        removedCount += 1;
      } else if (!activeInBase && !activeInCand) {
        status = "unchanged";
        statusLabel = "UNCHANGED";
        unchangedCount += 1;
      } else if (deltaPp >= eps) {
        status = "regressed";
        statusLabel = "REGRESSED";
        regressedCount += 1;
      } else if (deltaPp <= -eps) {
        status = "improved";
        statusLabel = "IMPROVED";
        improvedCount += 1;
      } else {
        status = "unchanged";
        statusLabel = "UNCHANGED";
        unchangedCount += 1;
      }

      if (minDeltaPp > 0 && Math.abs(deltaPp) < minDeltaPp) {
        return;
      }

      entries.push({
        function: key,
        status: status,
        statusLabel: statusLabel,
        baseSamples: baseSamples,
        candSamples: candSamples,
        deltaSamples: deltaSamples,
        basePct: basePct,
        candPct: candPct,
        deltaPp: deltaPp,
        baseSelfSamples: baseSelfSamples,
        candSelfSamples: candSelfSamples,
        baseSelfPct: baseSelfPct,
        candSelfPct: candSelfPct,
        selfDeltaPp: selfDeltaPp,
        baseInclusiveSamples: baseInclSamples,
        candInclusiveSamples: candInclSamples,
        baseInclusivePct: baseInclPct,
        candInclusivePct: candInclPct,
        inclusiveDeltaPp: inclDeltaPp,
      });
    });

    entries.sort(function (a, b) {
      const diff = Math.abs(b.deltaPp) - Math.abs(a.deltaPp);
      if (Math.abs(diff) > 1e-12) return diff;
      const peakDiff = Math.max(b.candPct, b.basePct) - Math.max(a.candPct, a.basePct);
      if (Math.abs(peakDiff) > 1e-12) return peakDiff;
      return a.function < b.function ? -1 : a.function > b.function ? 1 : 0;
    });

    const trimmed = entries.slice(0, top);
    return {
      error: null,
      baseLabel: base.label,
      candLabel: cand.label,
      unit: "samples",
      inclusive: inclusive,
      top: top,
      minDeltaPp: minDeltaPp,
      baseTotalSamples: base.totalSamples,
      candTotalSamples: cand.totalSamples,
      totalFunctions: allKeys.length,
      displayedFunctions: trimmed.length,
      regressedCount: regressedCount,
      improvedCount: improvedCount,
      addedCount: addedCount,
      removedCount: removedCount,
      unchangedCount: unchangedCount,
      entries: trimmed,
    };
  }

  function formatDeltaPp(deltaPp) {
    const d = Number.isFinite(deltaPp) ? deltaPp : 0;
    if (Math.abs(d) < 0.005) return "0.00pp";
    return (d > 0 ? "+" : "") + d.toFixed(2) + "pp";
  }

  function buildProfileDiffCliCommand(report, format) {
    const args = ["oa", "profile-diff"];
    if (report.inclusive) args.push("--inclusive");
    if (report.minDeltaPp !== 0.5) args.push("--min-delta", String(report.minDeltaPp));
    if (format === "json") args.push("--format", "json");
    args.push(shellQuoteOa(report.baseLabel || "before.folded"));
    args.push(shellQuoteOa(report.candLabel || "after.folded"));
    return args.join(" ");
  }

  function renderProfileDiffText(report) {
    const mode = report.inclusive ? "inclusive" : "self";
    const lines = [];
    lines.push(
      "oa profile-diff (" +
        mode +
        " share | min-delta " +
        report.minDeltaPp.toFixed(2) +
        "pp | top " +
        report.top +
        ")"
    );
    lines.push(
      "Base   : " + report.baseLabel + " (folded_stacks, total " + Math.round(report.baseTotalSamples) + ")"
    );
    lines.push(
      "Cand   : " + report.candLabel + " (folded_stacks, total " + Math.round(report.candTotalSamples) + ")"
    );
    lines.push(
      "Summary: " +
        report.regressedCount +
        " regressed | " +
        report.improvedCount +
        " improved | " +
        report.addedCount +
        " added | " +
        report.removedCount +
        " removed | " +
        report.unchangedCount +
        " unchanged (" +
        report.totalFunctions +
        " total)"
    );
    if (!report.entries.length) {
      lines.push("");
      lines.push("No hotspot shifts >= " + report.minDeltaPp.toFixed(2) + "pp detected.");
      return lines.join("\n");
    }
    lines.push("");
    const fnW = Math.max.apply(
      null,
      [10].concat(report.entries.map(function (e) { return e.function.length; }))
    );
    lines.push(
      "STATUS     " +
        "BASE %".padStart(7) +
        "  " +
        "CAND %".padStart(7) +
        "  " +
        "DELTA".padStart(9) +
        "  " +
        "SAMPLES".padStart(11) +
        "  FUNCTION"
    );
    report.entries.forEach(function (e) {
      const sampStr = Math.round(e.baseSamples) + "->" + Math.round(e.candSamples);
      lines.push(
        e.statusLabel.padEnd(9) +
          "  " +
          (e.basePct.toFixed(2) + "%").padStart(7) +
          "  " +
          (e.candPct.toFixed(2) + "%").padStart(7) +
          "  " +
          formatDeltaPp(e.deltaPp).padStart(9) +
          "  " +
          sampStr.padStart(11) +
          "  " +
          e.function.padEnd(fnW)
      );
    });
    return lines.join("\n");
  }

  function renderProfileDiffJson(report) {
    return JSON.stringify(
      {
        base_label: report.baseLabel,
        cand_label: report.candLabel,
        unit: report.unit,
        inclusive: report.inclusive,
        min_delta_pp: report.minDeltaPp,
        base_total_samples: report.baseTotalSamples,
        cand_total_samples: report.candTotalSamples,
        total_functions: report.totalFunctions,
        displayed_functions: report.displayedFunctions,
        regressed_count: report.regressedCount,
        improved_count: report.improvedCount,
        added_count: report.addedCount,
        removed_count: report.removedCount,
        unchanged_count: report.unchangedCount,
        entries: report.entries.map(function (e) {
          return {
            function: e.function,
            status: e.status,
            base_samples: e.baseSamples,
            cand_samples: e.candSamples,
            delta_samples: e.deltaSamples,
            base_pct: Number(e.basePct.toFixed(2)),
            cand_pct: Number(e.candPct.toFixed(2)),
            delta_pp: Number(e.deltaPp.toFixed(2)),
            self_delta_pp: Number(e.selfDeltaPp.toFixed(2)),
            inclusive_delta_pp: Number(e.inclusiveDeltaPp.toFixed(2)),
          };
        }),
      },
      null,
      2
    );
  }

  function buildProfileDiffSvgSpec(report) {
    const W = 600;
    const shown = report.entries.slice(0, 8);
    const rowH = 26;
    const topY = 30;
    const H = Math.max(82, topY + shown.length * rowH + 22);
    const labelW = 216;
    const rightPad = 78;
    const barAreaW = W - labelW - rightPad;
    const zeroX = labelW + barAreaW / 2;
    const halfW = barAreaW / 2 - 4;
    const maxAbs = Math.max.apply(
      null,
      [5.0].concat(shown.map(function (e) { return Math.abs(e.deltaPp); }))
    );

    const nodes = [];
    nodes.push({
      tag: "text",
      attrs: { x: "8", y: "18", class: "oa-svg-title" },
      text:
        "Hotspot share shift (" +
        (report.inclusive ? "inclusive" : "self") +
        " pp): left = faster/smaller, right = slower/larger",
    });

    if (!shown.length) {
      nodes.push({
        tag: "text",
        attrs: { x: fmtCoord(W / 2), y: "52", "text-anchor": "middle", class: "oa-svg-tick" },
        text: "No hotspot shifts >= " + report.minDeltaPp.toFixed(2) + "pp",
      });
      return {
        viewBox: "0 0 " + W + " " + H,
        ariaLabel: "Profile diff chart showing no hotspot shifts above threshold",
        nodes: nodes,
      };
    }

    // Center 0.0pp axis line
    nodes.push({
      tag: "line",
      attrs: {
        x1: fmtCoord(zeroX),
        y1: fmtCoord(topY - 4),
        x2: fmtCoord(zeroX),
        y2: fmtCoord(topY + shown.length * rowH),
        class: "oa-svg-pdiff-zero",
      },
    });

    shown.forEach(function (e, idx) {
      const cy = topY + idx * rowH + rowH / 2;
      const fnLabel =
        e.function.length > 29 ? "..." + e.function.slice(e.function.length - 26) : e.function;
      nodes.push({
        tag: "text",
        attrs: {
          x: fmtCoord(labelW - 8),
          y: fmtCoord(cy + 4),
          "text-anchor": "end",
          class: "oa-svg-pdiff-fn",
        },
        text: fnLabel,
      });

      const barW = Math.max(2, (Math.abs(e.deltaPp) / maxAbs) * halfW);
      const rectX = e.deltaPp >= 0 ? zeroX : zeroX - barW;
      const cls =
        e.status === "improved"
          ? "oa-svg-pdiff-imp"
          : e.status === "removed"
            ? "oa-svg-pdiff-rem"
            : e.status === "added"
              ? "oa-svg-pdiff-add"
              : "oa-svg-pdiff-reg";
      nodes.push({
        tag: "rect",
        attrs: {
          x: fmtCoord(rectX),
          y: fmtCoord(cy - 7),
          width: fmtCoord(barW),
          height: "14",
          rx: "2",
          class: cls,
        },
      });

      nodes.push({
        tag: "text",
        attrs: {
          x: fmtCoord(W - 6),
          y: fmtCoord(cy + 4),
          "text-anchor": "end",
          class: "oa-svg-pdiff-val",
        },
        text: formatDeltaPp(e.deltaPp),
      });
    });

    const axisY = topY + shown.length * rowH + 14;
    nodes.push({
      tag: "text",
      attrs: { x: fmtCoord(labelW), y: fmtCoord(axisY), class: "oa-svg-tick" },
      text: "-" + maxAbs.toFixed(1) + "pp",
    });
    nodes.push({
      tag: "text",
      attrs: { x: fmtCoord(zeroX), y: fmtCoord(axisY), "text-anchor": "middle", class: "oa-svg-tick" },
      text: "0pp",
    });
    nodes.push({
      tag: "text",
      attrs: {
        x: fmtCoord(labelW + barAreaW),
        y: fmtCoord(axisY),
        "text-anchor": "end",
        class: "oa-svg-tick",
      },
      text: "+" + maxAbs.toFixed(1) + "pp",
    });

    return {
      viewBox: "0 0 " + W + " " + H,
      ariaLabel:
        "Profile diff diverging bar chart (" +
        report.improvedCount +
        " improved, " +
        report.regressedCount +
        " regressed, " +
        report.addedCount +
        " added, " +
        report.removedCount +
        " removed)",
      nodes: nodes,
    };
  }

  function renderProfileDiffSvg(report) {
    const spec = buildProfileDiffSvgSpec(report);
    const parts = [
      '<svg xmlns="' +
        SVG_NS +
        '" class="oa-plot-svg" viewBox="' +
        spec.viewBox +
        '" role="img" aria-label="' +
        escapeXml(spec.ariaLabel) +
        '">',
    ];
    spec.nodes.forEach(function (n) {
      let attrStr = "";
      Object.keys(n.attrs).forEach(function (k) {
        attrStr += " " + k + '="' + escapeXml(n.attrs[k]) + '"';
      });
      if (n.text !== undefined) {
        parts.push("<" + n.tag + attrStr + ">" + escapeXml(n.text) + "</" + n.tag + ">");
      } else {
        parts.push("<" + n.tag + attrStr + "/>");
      }
    });
    parts.push("</svg>");
    return parts.join("");
  }

  function mountProfileDiffSvg(container, report) {
    if (!container || typeof document === "undefined") return;
    const spec = buildProfileDiffSvgSpec(report);
    container.textContent = "";
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "oa-plot-svg");
    svg.setAttribute("viewBox", spec.viewBox);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", spec.ariaLabel);
    spec.nodes.forEach(function (n) {
      const el = document.createElementNS(SVG_NS, n.tag);
      Object.keys(n.attrs).forEach(function (k) {
        el.setAttribute(k, n.attrs[k]);
      });
      if (n.text !== undefined) {
        el.textContent = n.text;
      }
      svg.appendChild(el);
    });
    container.appendChild(svg);
  }

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", function () {
      // ----- Mode tabs (Compare Gate / Suite Budgets / Profile Diff) -----
      const tabCompare = document.getElementById("oa-tab-compare");
      const tabSuite = document.getElementById("oa-tab-suite");
      const tabPdiff = document.getElementById("oa-tab-pdiff");
      const panelCompare = document.getElementById("oa-panel-compare");
      const panelSuite = document.getElementById("oa-panel-suite");
      const panelPdiff = document.getElementById("oa-panel-pdiff");

      const modeTabs = [
        { mode: "compare", tab: tabCompare, panel: panelCompare },
        { mode: "suite", tab: tabSuite, panel: panelSuite },
        { mode: "pdiff", tab: tabPdiff, panel: panelPdiff },
      ].filter(function (entry) {
        return Boolean(entry.tab && entry.panel);
      });

      function activateMode(mode, focusTab) {
        modeTabs.forEach(function (entry) {
          const active = entry.mode === mode;
          entry.tab.setAttribute("aria-selected", active ? "true" : "false");
          entry.tab.setAttribute("tabindex", active ? "0" : "-1");
          entry.panel.hidden = !active;
          if (active && focusTab && typeof entry.tab.focus === "function") {
            entry.tab.focus();
          }
        });
      }

      modeTabs.forEach(function (entry, idx) {
        entry.tab.addEventListener("click", function () {
          activateMode(entry.mode, false);
        });
        entry.tab.addEventListener("keydown", function (ev) {
          if (!ev || !ev.key) return;
          let nextIdx = -1;
          if (ev.key === "ArrowRight") nextIdx = (idx + 1) % modeTabs.length;
          else if (ev.key === "ArrowLeft") nextIdx = (idx - 1 + modeTabs.length) % modeTabs.length;
          else if (ev.key === "Home") nextIdx = 0;
          else if (ev.key === "End") nextIdx = modeTabs.length - 1;
          if (nextIdx !== -1) {
            if (typeof ev.preventDefault === "function") ev.preventDefault();
            activateMode(modeTabs[nextIdx].mode, true);
          }
        });
      });

      // ----- Tab 1: Compare Gate (Mann-Whitney U + Bootstrap 95% CI + Pareto) -----
      const presetsEl = document.getElementById("oa-presets");
      const baseInput = document.getElementById("oa-base-samples");
      const candInput = document.getElementById("oa-cand-samples");
      const baseRssInput = document.getElementById("oa-base-rss");
      const candRssInput = document.getElementById("oa-cand-rss");
      const maxRssInput = document.getElementById("oa-max-rss");
      const thresholdInput = document.getElementById("oa-threshold");
      const alphaInput = document.getElementById("oa-alpha");
      const equivInput = document.getElementById("oa-equivalent");
      const statusEl = document.getElementById("oa-status");
      const plotEl = document.getElementById("oa-plot");
      const resultEl = document.getElementById("oa-result");
      const outVerdict = document.getElementById("oa-verdict");
      const outSpeedup = document.getElementById("oa-speedup");
      const outCi = document.getElementById("oa-ci");
      const outPvalue = document.getElementById("oa-pvalue");
      const outBase = document.getElementById("oa-base-stats");
      const outCand = document.getElementById("oa-cand-stats");
      const outRss = document.getElementById("oa-rss-stats");
      const outCli = document.getElementById("oa-cli-cmd");

      if (presetsEl && baseInput && candInput && outVerdict) {
        function runEval() {
          const res = evaluateGate({
            baselineMs: baseInput.value,
            candidateMs: candInput.value,
            baselineRssMb: baseRssInput ? baseRssInput.value : 64.0,
            candidateRssMb: candRssInput ? candRssInput.value : 64.0,
            maxRssRegressionPct: maxRssInput ? maxRssInput.value : 10,
            thresholdPct: thresholdInput ? thresholdInput.value : 3,
            alpha: alphaInput ? alphaInput.value : 0.01,
            equivalent: equivInput ? equivInput.checked : true,
          });

          if (res.error) {
            if (statusEl) {
              statusEl.hidden = false;
              statusEl.className = "decoder-status is-error";
              statusEl.textContent = res.error;
            }
            if (resultEl) resultEl.hidden = true;
            if (plotEl) plotEl.hidden = true;
            return;
          }

          if (statusEl) statusEl.hidden = true;
          if (resultEl) resultEl.hidden = false;
          if (plotEl) {
            plotEl.hidden = false;
            mountPlotSvg(plotEl, res);
          }

          outVerdict.textContent = res.verdict + ": " + res.reason;
          outVerdict.className =
            res.tone === "ok" ? "policy-ok" : res.tone === "warn" ? "policy-warn" : "policy-block";

          if (outSpeedup) {
            outSpeedup.textContent =
              res.stats.speedupMedian.toFixed(2) +
              "x median (" +
              (res.wallDeltaPct >= 0 ? "+" : "") +
              res.wallDeltaPct.toFixed(1) +
              "% wall; paired median " +
              res.stats.pairedRatioMedian.toFixed(2) +
              "x)";
          }
          if (outCi) {
            outCi.textContent =
              "[" +
              res.stats.ci95Low.toFixed(3) +
              "x, " +
              res.stats.ci95High.toFixed(3) +
              "x] (2000 seeded Xorshift64 resamples)";
          }
          if (outPvalue) {
            outPvalue.textContent =
              "p = " +
              res.stats.mannWhitneyP.toFixed(4) +
              " (alpha = " +
              res.alpha +
              "; " +
              (res.stats.mannWhitneyP <= res.alpha ? "significant" : "not significant") +
              ")";
          }
          if (outBase) outBase.textContent = formatSummaryLine(res.stats.baseline);
          if (outCand) outCand.textContent = formatSummaryLine(res.stats.candidate);
          if (outRss) {
            outRss.textContent =
              res.baselineRssMb.toFixed(1) +
              " -> " +
              res.candidateRssMb.toFixed(1) +
              " MiB (" +
              (res.rssDeltaPct >= 0 ? "+" : "") +
              res.rssDeltaPct.toFixed(1) +
              "%; limit +" +
              res.maxRssRegressionPct.toFixed(1) +
              "%)";
          }
          if (outCli) outCli.textContent = buildCliCommand(res);
        }

        function applyPreset(preset, activeBtn) {
          baseInput.value = preset.baselineMs.join(", ");
          candInput.value = preset.candidateMs.join(", ");
          if (baseRssInput) baseRssInput.value = String(preset.baselineRssMb);
          if (candRssInput) candRssInput.value = String(preset.candidateRssMb);
          if (maxRssInput) maxRssInput.value = String(preset.maxRssRegressionPct);
          if (thresholdInput) thresholdInput.value = String(preset.thresholdPct);
          if (alphaInput) alphaInput.value = String(preset.alpha);
          if (equivInput) equivInput.checked = preset.equivalent;
          presetsEl.querySelectorAll(".preset-btn").forEach(function (b) {
            b.setAttribute("aria-pressed", b === activeBtn ? "true" : "false");
          });
          runEval();
        }

        PRESETS.forEach(function (preset, idx) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "preset-btn";
          btn.textContent = preset.label;
          btn.title = preset.note;
          btn.setAttribute("aria-pressed", idx === 0 ? "true" : "false");
          btn.addEventListener("click", function () {
            applyPreset(preset, btn);
          });
          presetsEl.appendChild(btn);
          if (idx === 0) applyPreset(preset, btn);
        });

        [baseInput, candInput, baseRssInput, candRssInput, maxRssInput, thresholdInput, alphaInput]
          .filter(Boolean)
          .forEach(function (el) {
            el.addEventListener("input", function () {
              presetsEl.querySelectorAll(".preset-btn").forEach(function (b) {
                b.setAttribute("aria-pressed", "false");
              });
              runEval();
            });
          });

        if (equivInput) {
          equivInput.addEventListener("change", function () {
            presetsEl.querySelectorAll(".preset-btn").forEach(function (b) {
              b.setAttribute("aria-pressed", "false");
            });
            runEval();
          });
        }
      }

      // ----- Tab 2: Suite Budgets (oa.toml) -----
      const suitePresetsEl = document.getElementById("oa-s-presets");
      const suiteTomlInput = document.getElementById("oa-s-toml");
      const suiteTagInput = document.getElementById("oa-s-tag");
      const suiteFilterInput = document.getElementById("oa-s-filter");
      const suiteTableBody = document.getElementById("oa-s-table-body");
      const suiteVerdictEl = document.getElementById("oa-s-verdict");
      const suiteRulesEl = document.getElementById("oa-s-rules");
      const suiteCliEl = document.getElementById("oa-s-cli-cmd");
      const suiteFmtGroup = document.getElementById("oa-s-format-group");
      const suiteCodeEl = document.getElementById("oa-s-output-code");

      if (suitePresetsEl && suiteTomlInput && suiteVerdictEl && suiteCodeEl) {
        let activeSuitePreset = SUITE_PRESETS[0];
        let activeSuiteFormat = "text";

        function renderSuiteTable(res) {
          if (!suiteTableBody) return;
          suiteTableBody.textContent = "";
          if (!res || res.error) return;
          res.results.forEach(function (r) {
            const tr = document.createElement("tr");
            const tdName = document.createElement("td");
            tdName.textContent = r.name;
            const tdTags = document.createElement("td");
            tdTags.textContent = r.tags.length ? r.tags.join(", ") : "-";
            const tdWall = document.createElement("td");
            tdWall.textContent =
              r.candidateMedianMs.toFixed(2) +
              (r.maxWallMs !== null ? " / " + r.maxWallMs.toFixed(1) + " ms" : " ms");
            const tdRss = document.createElement("td");
            tdRss.textContent =
              r.candidatePeakRssKib +
              (r.maxRssKib !== null ? " / " + Math.round(r.maxRssKib) + " KiB" : " KiB");
            const tdStatus = document.createElement("td");
            const badge = document.createElement("span");
            badge.className = "oa-badge oa-badge-" + r.tone;
            badge.textContent = r.label;
            tdStatus.appendChild(badge);
            tr.appendChild(tdName);
            tr.appendChild(tdTags);
            tr.appendChild(tdWall);
            tr.appendChild(tdRss);
            tr.appendChild(tdStatus);
            suiteTableBody.appendChild(tr);
          });
        }

        function runSuiteSim() {
          const res = evaluateSuite(suiteTomlInput.value, {
            configPath: activeSuitePreset.configPath,
            tag: suiteTagInput ? suiteTagInput.value : "",
            filter: suiteFilterInput ? suiteFilterInput.value : "",
          });
          if (res.error) {
            suiteVerdictEl.textContent = "Error: " + res.error;
            suiteVerdictEl.className = "policy-block";
            if (suiteRulesEl) suiteRulesEl.textContent = "Fix oa.toml or filter criteria to evaluate.";
            if (suiteCliEl) {
              suiteCliEl.textContent = buildSuiteCliCommand(
                {
                  configPath: activeSuitePreset.configPath,
                  tags: parseFilterTokens(suiteTagInput ? suiteTagInput.value : ""),
                  filters: parseFilterTokens(suiteFilterInput ? suiteFilterInput.value : ""),
                },
                activeSuiteFormat
              );
            }
            renderSuiteTable(null);
            suiteCodeEl.textContent = res.error;
            return;
          }

          suiteVerdictEl.textContent = res.passed
            ? "PASS (exit 0): " +
              res.selectedBenches +
              "/" +
              res.totalBenches +
              " benchmarks within budget (" +
              res.improvedCount +
              " improved, " +
              res.passedCount +
              " passed)"
            : "FAIL (exit 1): " +
              (res.budgetExceededCount + res.regressedCount + res.outputMismatchCount) +
              " failing out of " +
              res.selectedBenches +
              " selected";
          suiteVerdictEl.className = res.passed ? "policy-ok" : "policy-block";

          if (suiteRulesEl) {
            suiteRulesEl.textContent = res.sarifRuleIds.length
              ? res.sarifRuleIds.join(", ")
              : "None (all OA001..OA005 suite checks passed).";
          }
          if (suiteCliEl) {
            suiteCliEl.textContent = buildSuiteCliCommand(res, activeSuiteFormat);
          }
          renderSuiteTable(res);
          if (activeSuiteFormat === "json") {
            suiteCodeEl.textContent = renderSuiteJson(res);
          } else if (activeSuiteFormat === "sarif") {
            suiteCodeEl.textContent = renderSuiteSarif(res);
          } else {
            suiteCodeEl.textContent = renderSuiteText(res);
          }
        }

        function loadSuitePreset(preset) {
          activeSuitePreset = preset;
          suiteTomlInput.value = preset.toml;
          if (suiteTagInput) suiteTagInput.value = preset.defaultTag || "";
          if (suiteFilterInput) suiteFilterInput.value = preset.defaultFilter || "";
          runSuiteSim();
        }

        SUITE_PRESETS.forEach(function (preset, idx) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "preset-btn";
          btn.textContent = preset.label;
          btn.title = preset.note;
          btn.setAttribute("aria-pressed", idx === 0 ? "true" : "false");
          btn.addEventListener("click", function () {
            suitePresetsEl.querySelectorAll(".preset-btn").forEach(function (b) {
              b.setAttribute("aria-pressed", b === btn ? "true" : "false");
            });
            loadSuitePreset(preset);
          });
          suitePresetsEl.appendChild(btn);
        });

        if (suiteFmtGroup) {
          const fmtBtns = suiteFmtGroup.querySelectorAll("[data-oa-suite-format]");
          fmtBtns.forEach(function (btn) {
            btn.addEventListener("click", function () {
              activeSuiteFormat = btn.getAttribute("data-oa-suite-format") || "text";
              fmtBtns.forEach(function (b) {
                b.setAttribute("aria-pressed", b === btn ? "true" : "false");
              });
              runSuiteSim();
            });
          });
        }

        [suiteTomlInput, suiteTagInput, suiteFilterInput].filter(Boolean).forEach(function (el) {
          el.addEventListener("input", runSuiteSim);
        });

        loadSuitePreset(SUITE_PRESETS[0]);
      }

      // ----- Tab 3: Profile Diff (oa profile-diff) -----
      const pdiffPresetsEl = document.getElementById("oa-p-presets");
      const pdiffBaseInput = document.getElementById("oa-p-base");
      const pdiffCandInput = document.getElementById("oa-p-cand");
      const pdiffInclInput = document.getElementById("oa-p-inclusive");
      const pdiffMinDeltaInput = document.getElementById("oa-p-min-delta");
      const pdiffChartEl = document.getElementById("oa-p-chart");
      const pdiffSummaryEl = document.getElementById("oa-p-summary");
      const pdiffCliEl = document.getElementById("oa-p-cli-cmd");
      const pdiffFmtGroup = document.getElementById("oa-p-format-group");
      const pdiffCodeEl = document.getElementById("oa-p-output-code");

      if (pdiffPresetsEl && pdiffBaseInput && pdiffCandInput && pdiffSummaryEl && pdiffCodeEl) {
        let activePdiffPreset = PROFILE_DIFF_PRESETS[0];
        let activePdiffFormat = "text";

        function runPdiffSim() {
          const minDelta = pdiffMinDeltaInput ? Number(pdiffMinDeltaInput.value) : 0.5;
          const rep = compareProfiles(pdiffBaseInput.value, pdiffCandInput.value, {
            baseLabel: activePdiffPreset.baseLabel,
            candLabel: activePdiffPreset.candLabel,
            inclusive: pdiffInclInput ? pdiffInclInput.checked : false,
            minDeltaPp: Number.isFinite(minDelta) && minDelta >= 0 ? minDelta : 0.5,
          });
          if (rep.error) {
            pdiffSummaryEl.textContent = "Parse error: " + rep.error;
            pdiffSummaryEl.className = "policy-block";
            if (pdiffChartEl) pdiffChartEl.hidden = true;
            pdiffCodeEl.textContent = rep.error;
            return;
          }

          if (pdiffChartEl) {
            pdiffChartEl.hidden = false;
            mountProfileDiffSvg(pdiffChartEl, rep);
          }

          pdiffSummaryEl.textContent =
            rep.improvedCount +
            " improved, " +
            rep.regressedCount +
            " regressed, " +
            rep.addedCount +
            " added, " +
            rep.removedCount +
            " removed (" +
            Math.round(rep.baseTotalSamples) +
            " -> " +
            Math.round(rep.candTotalSamples) +
            " total samples)";
          pdiffSummaryEl.className =
            rep.regressedCount > 0 || rep.addedCount > 0 ? "policy-warn" : "policy-ok";

          if (pdiffCliEl) {
            pdiffCliEl.textContent = buildProfileDiffCliCommand(rep, activePdiffFormat);
          }
          pdiffCodeEl.textContent =
            activePdiffFormat === "json" ? renderProfileDiffJson(rep) : renderProfileDiffText(rep);
        }

        function loadPdiffPreset(preset) {
          activePdiffPreset = preset;
          pdiffBaseInput.value = preset.baseFolded;
          pdiffCandInput.value = preset.candFolded;
          if (pdiffInclInput) pdiffInclInput.checked = Boolean(preset.inclusive);
          if (pdiffMinDeltaInput) pdiffMinDeltaInput.value = String(preset.minDeltaPp);
          runPdiffSim();
        }

        PROFILE_DIFF_PRESETS.forEach(function (preset, idx) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "preset-btn";
          btn.textContent = preset.label;
          btn.title = preset.note;
          btn.setAttribute("aria-pressed", idx === 0 ? "true" : "false");
          btn.addEventListener("click", function () {
            pdiffPresetsEl.querySelectorAll(".preset-btn").forEach(function (b) {
              b.setAttribute("aria-pressed", b === btn ? "true" : "false");
            });
            loadPdiffPreset(preset);
          });
          pdiffPresetsEl.appendChild(btn);
        });

        if (pdiffFmtGroup) {
          const fmtBtns = pdiffFmtGroup.querySelectorAll("[data-oa-pdiff-format]");
          fmtBtns.forEach(function (btn) {
            btn.addEventListener("click", function () {
              activePdiffFormat = btn.getAttribute("data-oa-pdiff-format") || "text";
              fmtBtns.forEach(function (b) {
                b.setAttribute("aria-pressed", b === btn ? "true" : "false");
              });
              runPdiffSim();
            });
          });
        }

        [pdiffBaseInput, pdiffCandInput, pdiffMinDeltaInput].filter(Boolean).forEach(function (el) {
          el.addEventListener("input", runPdiffSim);
        });
        if (pdiffInclInput) {
          pdiffInclInput.addEventListener("change", runPdiffSim);
        }

        loadPdiffPreset(PROFILE_DIFF_PRESETS[0]);
      }
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      PRESETS: PRESETS,
      SUITE_SARIF_RULES: SUITE_SARIF_RULES,
      SUITE_PRESETS: SUITE_PRESETS,
      PROFILE_DIFF_PRESETS: PROFILE_DIFF_PRESETS,
      BOOTSTRAP_SEED: BOOTSTRAP_SEED,
      parseSamples: parseSamples,
      percentileSorted: percentileSorted,
      summarize: summarize,
      erfcApprox: erfcApprox,
      mannWhitneyUPvalue: mannWhitneyUPvalue,
      bootstrapSpeedupCi: bootstrapSpeedupCi,
      compareSamples: compareSamples,
      evaluateGate: evaluateGate,
      buildCliCommand: buildCliCommand,
      buildPlotSpec: buildPlotSpec,
      renderPlotSvg: renderPlotSvg,
      globMatch: globMatch,
      parseSuiteToml: parseSuiteToml,
      benchMatchesFilters: benchMatchesFilters,
      evaluateSuite: evaluateSuite,
      buildSuiteCliCommand: buildSuiteCliCommand,
      renderSuiteText: renderSuiteText,
      renderSuiteJson: renderSuiteJson,
      renderSuiteSarif: renderSuiteSarif,
      parseFoldedStacks: parseFoldedStacks,
      compareProfiles: compareProfiles,
      buildProfileDiffCliCommand: buildProfileDiffCliCommand,
      buildProfileDiffSvgSpec: buildProfileDiffSvgSpec,
      renderProfileDiffSvg: renderProfileDiffSvg,
      renderProfileDiffText: renderProfileDiffText,
      renderProfileDiffJson: renderProfileDiffJson,
    };
  }
})();
