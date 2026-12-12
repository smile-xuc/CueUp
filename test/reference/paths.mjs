import { lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Choose one directory for both the inventory and journal. Never merge accounts.
export function dataDirectory(home=homedir(),exists=path=>lstatSync(path,{throwIfNoEntry:false})){
  const current=join(home,'.local','share','CueUp')
  const legacy=join(home,'.local','share','CrewUP')
  return !exists(current) && exists(legacy) ? legacy : current
}
