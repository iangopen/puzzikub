/** childJobs.ts — run a script's own work on several processes. For build scripts and
 * harnesses only (node), never for the app. */
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'

export const PROCESSES = Math.min(14, Math.max(1, availableParallelism() - 4))

/** Start this same script once per item of `args`, with that item as its last argument, and
 * collect the JSON each one prints. A child that fails makes the whole call fail. */
export function children<T>(args: string[]): Promise<T[]> {
  return Promise.all(args.map(arg => new Promise<T>((done, fail) => {
    const c = spawn(process.execPath, [...process.execArgv, process.argv[1], arg], { stdio: ['ignore', 'pipe', 'inherit'] })
    let text = ''
    c.stdout.on('data', d => { text += d })
    c.on('close', code => { try { done(JSON.parse(text)) } catch { fail(new Error(`child "${arg.slice(0, 40)}" ended with ${code}`)) } })
  })))
}
