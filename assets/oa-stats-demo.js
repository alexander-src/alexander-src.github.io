/**
 * Client-side oa statistical benchmark & Pareto guardrail playground.
 * Mirrors oa's Rust src/stats.rs and src/session.rs math 1:1:
 *   - Linear-interpolated percentiles, median, IQR, mean, MAD, and CV%
 *   - Two-sided Mann-Whitney U test with tie correction and continuity correction
 *   - Deterministic Xorshift64 (seed 0x0a5eed2026112601) bootstrap 95% CI
 *   - Pareto wall + Peak RSS + SHA-256 equivalence gate
 *   - Theme-aware, CSP-safe inline SVG strip/box plot and CI chart (zero inline styles)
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

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", function () {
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

      if (!presetsEl || !baseInput || !candInput || !outVerdict) return;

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
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      PRESETS: PRESETS,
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
    };
  }
})();
