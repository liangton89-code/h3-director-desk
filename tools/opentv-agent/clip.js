const t = await navigator.clipboard.readText().catch(e=>"ERR:"+e.name); return JSON.stringify({clip:t})
