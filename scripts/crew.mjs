// Keep the pre-rename CLI working for existing local scripts.
import { pathToFileURL } from 'node:url'
import { main } from './cueup.mjs'
export * from './cueup.mjs'

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) await main()
