// Disabled: this function could be called by anyone and nothing legitimate depends on it.
// See the pull request for what replaces it.
Deno.serve(() =>
  new Response(JSON.stringify({ error: "This function is disabled" }), {
    status: 410,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  }),
);
