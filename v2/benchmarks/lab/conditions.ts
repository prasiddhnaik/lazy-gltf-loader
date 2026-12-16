import { cpus, loadavg } from 'node:os'
import { execFileSync } from 'node:child_process'

const snapshot = () => cpus().map(cpu => cpu.times)
export function busySince() {
  const before = snapshot()
  return () => snapshot().reduce((busy, cpu, i) => {
    const previous = before[i]
    const total = Object.values(cpu).reduce((n,t) => n + t) - Object.values(previous).reduce((n,t) => n + t)
    const idle = cpu.idle - previous.idle
    return busy + (total > 0 ? 1 - idle / total : 0)
  }, 0)
}

export async function conditions() {
  // Gate before loading, never remove a completed observation. If the
  // machine remains busy, stop with the partial raw evidence intact.
  const cores = cpus().length
  for (let waits = 0; waits < 120; waits++) {
    const read = busySince()
    await Bun.sleep(100)
    const busyBefore = read()
    if (busyBefore < cores / 2) return { busyBefore, cores, load1: loadavg()[0], waits }
    await Bun.sleep(900)
  }
  throw Error('CPU utilization stayed at or above half capacity for two minutes')
}

// These are OS warnings, not temperature or frequency measurements.
export function power() {
  if (process.platform !== 'darwin') return { supply: 'unknown' }
  const read = (key: string) => execFileSync('pmset', ['-g', key], { encoding: 'utf8' }).trim()
  const battery = read('batt')
  return { supply: battery.split('\n')[0], percent: Number(battery.match(/(\d+)%/)?.[1] ?? NaN),
    thermal: read('therm') }
}
