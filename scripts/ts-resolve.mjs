// Node resolves ESM specifiers literally; the web modules are written for Next's
// resolver, which tries extensions. This adds that one rule so a script can
// import the very files the browser runs instead of a copy of them.
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (!specifier.startsWith('.') || /\.[a-z]+$/.test(specifier)) throw error
      return nextResolve(`${specifier}.ts`, context)
    }
  },
})
