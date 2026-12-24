// Lets Node load the real edge functions: Supabase imports are replaced by a recorder.
import { register } from "node:module";

const stub = `
export function createClient() {
  const log = globalThis.__db;
  const chain = (table) => {
    const q = {};
    for (const m of ["select","eq","in","gte","lte","limit","update","upsert","insert","delete","maybeSingle","order"]) {
      q[m] = (...args) => { log.push([table, m, ...args]); return q; };
    }
    q.then = (ok, bad) => Promise.resolve({ data: globalThis.__rows[table] ?? [], error: null }).then(ok, bad);
    return q;
  };
  return { from: (table) => chain(table) };
}`;

const hooks = `
export async function resolve(specifier, context, next) {
  if (specifier.startsWith("https://esm.sh/@supabase/") || specifier.startsWith("jsr:@supabase/"))
    return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true };
  return next(specifier, context);
}`;

register("data:text/javascript," + encodeURIComponent(hooks));
