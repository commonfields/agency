import { describe,it,expect } from "vitest"
import { nextTaskRun, TaskSchedule } from "./agent-schedules.js"
import { decode } from "./record-routes.js"
describe("recurring task clocks",() => {
  it("resolves local weekdays and skips a repeated fall-back hour",() => {
    const schedule = { kind: "daily",time: "01:30",timeZone: "America/New_York",weekdays: [0,1,2,3,4,5,6] } as const
    expect(nextTaskRun(schedule,new Date("2026-11-01T04:00:00Z")).toISOString()).toBe("2026-11-01T05:30:00.000Z")
    expect(nextTaskRun(schedule,new Date("2026-11-01T05:31:00Z")).toISOString()).toBe("2026-11-02T06:30:00.000Z")
    expect(nextTaskRun({ ...schedule,time: "02:30" },new Date("2026-03-08T05:00:00Z")).toISOString()).toBe("2026-03-09T06:30:00.000Z")
  })
  it("uses the named zone, not server local time",() => {
    expect(nextTaskRun({ kind: "daily",time: "09:00",timeZone: "Asia/Makassar",weekdays: [1] },new Date("2026-12-06T00:00:00Z")).toISOString()).toBe("2026-12-07T01:00:00.000Z")
    expect(nextTaskRun({ kind: "interval",minutes: 60 },new Date("2026-12-06T00:00:00Z")).toISOString()).toBe("2026-12-06T01:00:00.000Z")
  })
  it("refuses malformed clocks, zones, empty weekdays and excessive frequencies",() => {
    expect(decode(TaskSchedule,{ kind: "interval",minutes: 1 })).toBeNull()
    expect(decode(TaskSchedule,{ kind: "daily",time: "25:00",timeZone: "UTC",weekdays: [1] })).toBeNull()
    expect(decode(TaskSchedule,{ kind: "daily",time: "09:00",timeZone: "unknown",weekdays: [1] })).toBeNull()
    expect(decode(TaskSchedule,{ kind: "daily",time: "09:00",timeZone: "UTC",weekdays: [] })).toBeNull()
  })
})
