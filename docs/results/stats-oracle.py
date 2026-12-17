"""
S1 oracle: independent reference values for the statistics engine tests (packages/stats).

Run with the scratch venv OUTSIDE the repository (nothing is added to package.json or the lockfile):
    <venv>/bin/python -I docs/results/stats-oracle.py <fixtures.ts> <log.txt>

It prints and logs: the date, the Python/NumPy/SciPy versions, and every reference value with the SciPy/NumPy
call that produced it, and writes the same values into a TypeScript fixture file with a provenance header.
numpy 2.5.5 and scipy 1.18.1 were installed with `pip install --only-binary :all: numpy==2.5.5 scipy==1.18.1`.
"""
import datetime
import json
import platform
import sys

import numpy as np
import scipy
from scipy import optimize, special, stats

fixtures_path, log_path = sys.argv[1], sys.argv[2]
log = []
fx = {}


def say(s=""):
    log.append(s)
    print(s)


say(f"date (UTC): {datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')}")
say(f"python {platform.python_version()}  numpy {np.__version__}  scipy {scipy.__version__}")
say("install command: pip install --only-binary :all: numpy==2.5.5 scipy==1.18.1")
say(f"script: docs/results/stats-oracle.py   args: <fixtures.ts> <log.txt>")
say()

# ---------------------------------------------------------------- 1. normal
ps = [1e-12, 1e-8, 1e-5, 0.001, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.975, 0.99, 0.999, 1 - 1e-8]
fx["normalQuantile"] = [[p, float(stats.norm.ppf(p))] for p in ps]
xs = [-8.0, -5.0, -3.0, -1.96, -1.645, -1.0, -0.1, 0.0, 0.5, 1.0, 1.645, 2.0, 3.5, 6.0]
fx["normalCdf"] = [[x, float(stats.norm.cdf(x))] for x in xs]
say("scipy.stats.norm.ppf / norm.cdf: %d + %d values" % (len(ps), len(xs)))

# ---------------------------------------------------------------- 2. t
dfs = [1, 2, 3, 5, 10, 19, 29, 99, 299, 4999]
fx["tQuantile"] = [[0.95, df, float(stats.t.ppf(0.95, df))] for df in dfs] + [
    [0.975, 10, float(stats.t.ppf(0.975, 10))],
    [0.999, 7, float(stats.t.ppf(0.999, 7))],
    [0.8, 4.5, float(stats.t.ppf(0.8, 4.5))],
]
fx["tCdf"] = [[t, df, float(stats.t.cdf(t, df))] for t, df in
              [(-3.0, 4), (-1.5, 19), (-0.3, 99), (0.0, 7), (0.7, 2), (1.7291, 19), (2.5, 29), (6.0, 10), (-12.0, 3)]]
fx["tSurvival"] = [[t, df, float(stats.t.sf(t, df))] for t, df in [(3.0, 4), (8.0, 19), (1.645, 99), (-2.0, 7)]]
say("scipy.stats.t.ppf / t.cdf / t.sf values written")

# ---------------------------------------------------------------- 3. special functions
fx["lnGamma"] = [[x, float(special.gammaln(x))] for x in [0.3, 0.5, 1.0, 1.5, 2.0, 2.5, 7.0, 25.5, 100.0, 2500.5]]
fx["erfc"] = [[z, float(special.erfc(z))] for z in [-2.0, -0.5, 0.0, 0.3, 1.0, 2.5, 5.0, 8.0]]
fx["betaIncomplete"] = [[a, b, x, float(special.betainc(a, b, x))] for a, b, x in
                        [(0.5, 0.5, 0.3), (2.0, 3.0, 0.4), (9.5, 0.5, 0.95), (49.5, 0.5, 0.01), (0.5, 2.5, 0.999), (10.0, 10.0, 0.5)]]
say("scipy.special gammaln / erfc / betainc values written")

# ---------------------------------------------------------------- 4. t-interval fixture
d5 = [0.1, -0.2, 0.0, 0.3, -0.1]
d5a = np.array(d5)
m, s, n = d5a.mean(), d5a.std(ddof=1), len(d5a)
tcrit = stats.t.ppf(0.95, n - 1)
delta = 0.05
fx["tInterval5"] = {
    "d": d5, "delta": delta, "mean": float(m), "sd": float(s), "tcrit": float(tcrit),
    "lo": float(m - tcrit * s / np.sqrt(n)), "hi": float(m + tcrit * s / np.sqrt(n)),
    "pFail": float(stats.t.cdf((m + delta) / (s / np.sqrt(n)), n - 1)),
}
say(f"t interval n=5: mean={m:.10f} sd={s:.10f} t={tcrit:.10f} lo={fx['tInterval5']['lo']:.10f} hi={fx['tInterval5']['hi']:.10f}")

rng = np.random.default_rng(20261217)
d20 = np.round(rng.normal(-0.01, 0.12, 20), 6)
m, s, n = d20.mean(), d20.std(ddof=1), 20
tcrit = stats.t.ppf(0.95, n - 1)
fx["tInterval20"] = {
    "d": d20.tolist(), "delta": 0.05, "mean": float(m), "sd": float(s),
    "lo": float(m - tcrit * s / np.sqrt(n)), "hi": float(m + tcrit * s / np.sqrt(n)),
    "pFail": float(stats.t.cdf((m + 0.05) / (s / np.sqrt(n)), n - 1)),
}
# scipy's own confidence interval as a cross-check of the formula itself
ci = stats.ttest_1samp(d20, 0.0).confidence_interval(confidence_level=0.90)
assert abs(ci.low - fx["tInterval20"]["lo"]) < 1e-12 and abs(ci.high - fx["tInterval20"]["hi"]) < 1e-12
say(f"t interval n=20 (rng seed 20261217): lo={fx['tInterval20']['lo']:.10f} hi={fx['tInterval20']['hi']:.10f}  [matches ttest_1samp CI]")

# ---------------------------------------------------------------- 5. BCa (numpy second implementation + scipy.stats.bootstrap)
def bca_numpy(d, alpha, B, seed, midrank=True):
    g = np.random.default_rng(seed)
    n = len(d)
    theta = d.mean()
    idx = g.integers(0, n, size=(B, n))
    boot = d[idx].mean(axis=1)
    less = np.sum(boot < theta)
    equal = np.sum(boot == theta)
    prop = (less + (0.5 * equal if midrank else 0.0)) / B
    z0 = stats.norm.ppf(prop)
    jack = np.array([np.delete(d, i).mean() for i in range(n)])
    dev = jack.mean() - jack
    a = np.sum(dev ** 3) / (6.0 * np.sum(dev ** 2) ** 1.5)
    out = []
    for q in (alpha, 1 - alpha):
        z = stats.norm.ppf(q)
        lvl = stats.norm.cdf(z0 + (z0 + z) / (1 - a * (z0 + z)))
        out.append(float(np.quantile(boot, lvl, method="linear")))  # type 7
    return z0, a, out[0], out[1], boot


skew = np.round(rng.lognormal(0.0, 0.9, 25), 6)
skew = np.round(skew - skew.mean() + 0.01, 6)  # a right-skewed, continuous, tie-free difference vector
z0, a, lo, hi, boot = bca_numpy(skew, 0.05, 2_000_000, 11)
sp = stats.bootstrap((skew,), np.mean, confidence_level=0.90, method="BCa", n_resamples=200_000,
                     random_state=np.random.default_rng(12), vectorized=True)
se = skew.std(ddof=1) / np.sqrt(len(skew))
fx["bcaSkew"] = {
    "d": skew.tolist(), "z0": float(z0), "a": float(a), "lo": lo, "hi": hi,
    "scipyLo": float(sp.confidence_interval.low), "scipyHi": float(sp.confidence_interval.high), "se": float(se),
}
say(f"BCa skew n=25: numpy(B=2e6) z0={z0:.5f} a={a:.8f} lo={lo:.6f} hi={hi:.6f}; "
    f"scipy.stats.bootstrap(BCa, B=2e5) lo={sp.confidence_interval.low:.6f} hi={sp.confidence_interval.high:.6f}; SE={se:.6f}")

ties = np.array([0.0] * 14 + [0.25, -0.25, 0.5, 0.25, -0.5, 0.25, 0.25, 0.0, 0.5, -0.25, 0.25, 0.0, 0.25, 0.5, -0.25, 0.25])
z0t, at, lot, hit, _ = bca_numpy(ties, 0.05, 2_000_000, 21, midrank=True)
z0s, _, _, _, _ = bca_numpy(ties, 0.05, 2_000_000, 21, midrank=False)
fx["bcaTies"] = {"d": ties.tolist(), "z0": float(z0t), "a": float(at), "lo": lot, "hi": hit,
                 "z0StrictRank": float(z0s), "se": float(ties.std(ddof=1) / np.sqrt(len(ties)))}
say(f"BCa ties n={len(ties)}: numpy mid-rank z0={z0t:.5f} (strict-rank z0={z0s:.5f}) a={at:.6f} lo={lot:.6f} hi={hit:.6f}")

# ---------------------------------------------------------------- 6. Tango: numerical restricted MLE (no closed form used)
def restricted_numeric(b, c, n, theta):
    """Max of the multinomial log-likelihood over (p10, p01, p11, p00) subject to p10 - p01 = theta (p10 = cand 1, base 0)."""
    n11n00 = n - b - c

    def negll(q):  # q = p01
        p10, p01, rest = q + theta, q, 1.0 - 2 * q - theta
        if p10 < 0 or p01 < 0 or rest < 0:
            return np.inf
        ll = 0.0
        for cnt, p in ((b, p10), (c, p01), (n11n00, rest)):
            if cnt > 0:
                if p <= 0:
                    return np.inf
                ll += cnt * np.log(p)
        return -ll

    lo_q, hi_q = max(0.0, -theta), (1.0 - theta) / 2.0
    res = optimize.minimize_scalar(negll, bounds=(lo_q, hi_q), method="bounded", options={"xatol": 1e-14})
    return float(res.x)


def tango_numeric(b, c, n, theta):
    q = restricted_numeric(b, c, n, theta)
    p10, p01 = q + theta, q
    var = (p10 + p01) - theta ** 2  # variance of one case difference under the restricted MLE
    return (b - c - n * theta) / np.sqrt(n * var), q, var


tango_cases = [(12, 5, 60), (3, 9, 40), (0, 4, 30), (7, 7, 100), (20, 2, 50), (1, 0, 25)]
rows = []
for b, c, n in tango_cases:
    for theta in (-0.2, -0.05, 0.0, 0.1, 0.3):
        stat, q, var = tango_numeric(b, c, n, theta)
        rows.append([b, c, n, theta, float(stat), float(q), float(var)])
fx["tangoScore"] = rows
z = stats.norm.ppf(0.95)
limits = []
for b, c, n in tango_cases:
    est = (b - c) / n

    def g_lo(t, b=b, c=c, n=n):
        return tango_numeric(b, c, n, t)[0] - z

    def g_hi(t, b=b, c=c, n=n):
        return tango_numeric(b, c, n, t)[0] + z

    lo_lim = -1.0 if g_lo(-0.999999) <= 0 else optimize.brentq(g_lo, -0.999999, est, xtol=1e-13)
    hi_lim = 1.0 if g_hi(0.999999) >= 0 else optimize.brentq(g_hi, est, 0.999999, xtol=1e-13)
    stat_margin, _, _ = tango_numeric(b, c, n, -0.05)
    limits.append([b, c, n, float(lo_lim), float(hi_lim), float(stat_margin)])
fx["tangoLimits"] = limits
say(f"Tango: {len(rows)} score values and {len(limits)} intervals from numerical restricted MLE "
    "(scipy.optimize.minimize_scalar bounded, brentq); no closed-form q used")

# ---------------------------------------------------------------- 7. cases needed (same fixed-point iteration as the engine)
def cases_needed(sigma, delta, alpha, power):
    zp = stats.norm.ppf(power)
    n = ((stats.norm.ppf(1 - alpha) + zp) * sigma / delta) ** 2
    for _ in range(60):
        t = stats.t.ppf(1 - alpha, max(1.0, n - 1))
        nxt = ((t + zp) * sigma / delta) ** 2
        done = abs(nxt - n) < 1e-9
        n = nxt
        if done:
            break
    return int(max(2, np.ceil(n)))


fx["casesNeeded"] = [[s_, dl, al, pw, cases_needed(s_, dl, al, pw)] for s_, dl, al, pw in
                     [(0.2, 0.05, 0.05, 0.8), (0.3, 0.05, 0.05, 0.8), (0.15, 0.02, 0.05, 0.8), (0.4, 0.10, 0.05, 0.8),
                      (0.2, 0.05, 0.025, 0.8), (0.1, 0.03, 0.05, 0.9)]]
say("cases needed: 6 values (same iteration as the engine, scipy t.ppf)")

# ---------------------------------------------------------------- write
header = f"""// GENERATED by docs/results/stats-oracle.py. Do not edit by hand.
// Provenance: python {platform.python_version()}, numpy {np.__version__}, scipy {scipy.__version__} (binary wheels,
// installed with `pip install --only-binary :all: numpy==2.5.5 scipy==1.18.1` in a scratch venv outside the repository),
// generated {datetime.datetime.now(datetime.timezone.utc).date().isoformat()}. Each table is named after the engine function it checks;
// the SciPy/NumPy call behind each is listed in docs/results/stats-oracle.txt. Tango values come from a NUMERICAL
// restricted maximum-likelihood fit (scipy.optimize), not from the closed form the engine uses.
"""
with open(fixtures_path, "w", encoding="utf-8") as fh:
    fh.write(header + "\nexport const oracle = " + json.dumps(fx, indent=2) + " as const;\n")
with open(log_path, "w", encoding="utf-8") as fh:
    fh.write("\n".join(log) + "\n")
