import variant from '@jitl/quickjs-asmjs-mjs-release-sync'
import { newQuickJSWASMModuleFromVariant, type QuickJSWASMModule } from 'quickjs-emscripten-core'
import { fail } from './cf'

// Only the interpreter is reused. No guest handles, globals or callbacks survive a call.
// Never share pending I/O across Worker requests.
let engine: QuickJSWASMModule | undefined
export async function runIsolated(code: string, args?: { input: unknown; data: unknown }) {
  const input = args && JSON.stringify(args)
  if (input && new TextEncoder().encode(input).length > 512_000) fail(413, 'app_input', 'Use a smaller View or page')
  const module = engine ??= await newQuickJSWASMModuleFromVariant(variant)
  const runtime = module.newRuntime()
  try {
    let ticks = 0
    // Worker clocks can remain frozen during synchronous work. Count VM interrupts.
    runtime.setInterruptHandler(() => ++ticks > 100)
    runtime.setMemoryLimit(4 * 1024 * 1024)
    runtime.setMaxStackSize(128 * 1024)
    const vm = runtime.newContext({ intrinsics: { BaseObjects: true, Eval: true, JSON: true, MapSet: true, Date: true } })
    try {
      if (input) vm.newString(input).consume(handle => vm.setProp(vm.global, 'payload', handle))
      const result = vm.evalCode(`"use strict";
        const {input, data} = JSON.parse(payload);
        JSON.stringify((function () {\n${code}\n})())`, 'handler.js', { type: 'global', compileOnly: !args })
      if (result.error) {
        result.error.dispose()
        fail(422, 'app_handler', ticks > 100 ? 'Handler execution budget exceeded' : args ? 'Handler failed' : 'Invalid handler syntax')
      }
      return result.value.consume(handle => {
        if (!args) return
        if (vm.typeof(handle) !== 'string') fail(422, 'app_result', 'Return a JSON value')
        const text = vm.getString(handle)
        if (new TextEncoder().encode(text).length > 64_000) fail(413, 'app_result', 'Handler result exceeds 64 KB')
        return JSON.parse(text) as unknown
      })
    } finally { vm.dispose() }
  } finally { runtime.dispose() }
}
