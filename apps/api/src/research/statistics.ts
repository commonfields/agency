import { Schema } from "effect"

const Finite = Schema.Number.pipe(Schema.finite())
export const Series = Schema.Array(Schema.Struct({ date: Schema.String.pipe(Schema.pattern(/^\d{4}-\d{2}-\d{2}$/),Schema.filter(s => Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s)),treated: Finite,control: Finite })).pipe(Schema.minItems(8),Schema.maxItems(2000),Schema.filter(rows => new Set(rows.map(r => r.date)).size === rows.length))
export type Series = typeof Series.Type
export const mean = (xs: readonly number[]) => xs.reduce((s,x) => s+x,0)/xs.length
export const wilson = (successes: number,n: number) => {
  if (n <= 0 || successes < 0 || successes > n) return null
  const z = 1.959963984540054,p = successes/n,divisor = 1+z*z/n
  const center = (p+z*z/(2*n))/divisor,half = z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/divisor
  return { lower: Math.max(0,center-half),upper: Math.min(1,center+half),n }
}
export const correlation = (xs: readonly number[],ys: readonly number[]) => {
  if (xs.length !== ys.length || xs.length < 8 || ![...xs,...ys].every(Number.isFinite)) return null
  const x = mean(xs),y = mean(ys)
  let xx = 0,yy = 0,xy = 0
  for (let i = 0;i < xs.length;i++) { const a = xs[i]!-x,b = ys[i]!-y; xx+=a*a; yy+=b*b; xy+=a*b }
  return xx > 0 && yy > 0 ? Math.max(-1,Math.min(1,xy/Math.sqrt(xx*yy))) : null
}

/** Matched-period difference-in-differences. Descriptive estimate only, without a causal claim. */
export const controlledChange = (series: Series,intervention: string) => {
  const sorted = [...series].sort((a,b) => a.date.localeCompare(b.date)),before = sorted.filter(r => r.date < intervention),after = sorted.filter(r => r.date >= intervention)
  if (before.length < 4 || after.length < 4) return { status: "INSUFFICIENT_DATA" as const,before: before.length,after: after.length }
  const pre = before.map(r => r.treated-r.control),post = after.map(r => r.treated-r.control)
  const effect = mean(post)-mean(pre)
  const preTrend = correlation(before.map((_,i) => i),pre)
  const xs = before.map(r => Date.parse(r.date))
  const spacing = xs.slice(1).map((x,i) => x-xs[i]!)
  const regular = new Set(spacing).size === 1 && sorted.slice(1).every((r,i) => Date.parse(r.date)-Date.parse(sorted[i]!.date) === spacing[0])
  return { status: "COMPUTED" as const,method: "Matched-period difference-in-differences",effect,treatedBefore: mean(before.map(r => r.treated)),treatedAfter: mean(after.map(r => r.treated)),controlBefore: mean(before.map(r => r.control)),controlAfter: mean(after.map(r => r.control)),before: before.length,after: after.length,preTrendCorrelation: preTrend,regularIntervals: regular,
    interpretation: "Descriptive association, not causal attribution. Parallel trends, seasonality, measurement changes, interference and serial dependence require review. No causal confidence interval or significance claim is produced." }
}

export const ClassificationReview = Schema.Array(Schema.Struct({ expected: Schema.String,predicted: Schema.String,probabilityOfExpected: Finite.pipe(Schema.between(0,1)) })).pipe(Schema.minItems(1),Schema.maxItems(500))
export const auditClassification = (rows: typeof ClassificationReview.Type) => {
  const correct = rows.filter(r => r.expected === r.predicted).length
  const labels = [...new Set(rows.flatMap(r => [r.expected,r.predicted]))]
  const classes = labels.map(label => {
    const tp = rows.filter(r => r.expected === label && r.predicted === label).length
    const predicted = rows.filter(r => r.predicted === label).length,expected = rows.filter(r => r.expected === label).length
    return { label,precision: predicted ? tp/predicted : null,recall: expected ? tp/expected : null,f1: predicted+expected ? 2*tp/(predicted+expected) : null,support: expected }
  })
  return { n: rows.length,accuracy: correct/rows.length,accuracyInterval95: wilson(correct,rows.length),meanTrueClassLogLoss: -mean(rows.map(r => Math.log(Math.max(1e-15,r.probabilityOfExpected)))),classes,
    note: "Quality is relative to the operator's supplied reference labels. Model confidence is uncalibrated; this audit does not validate the underlying facts." }
}
