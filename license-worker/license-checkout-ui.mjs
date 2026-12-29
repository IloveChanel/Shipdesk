// Adds local copy and save controls to existing license completion pages.
// The original Worker remains responsible for payment validation and issuance.
const licenseControlsSource = "function licenseControls(product) {\n  const seen = new WeakSet();\n  const keyPattern = /^(?:[a-f0-9]{64}|(?:[A-Z0-9]{2,12}-){2,7}[A-Z0-9]{3,12})$/;\n  function scan() {\n    if (!document.body) return;\n    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);\n    const matches = [];\n    let node;\n    while ((node = walker.nextNode())) {\n      const parent = node.parentElement;\n      if (!parent || parent.closest('script,style,button,textarea,template,[data-license-controls]') || seen.has(node)) continue;\n      const key = node.textContent.trim();\n      if (keyPattern.test(key)) matches.push([node, parent, key]);\n    }\n    for (const [text, parent, key] of matches) {\n      seen.add(text);\n      const box = document.createElement('div');\n      box.dataset.licenseControls = 'true';\n      const message = document.createElement('p');\n      message.textContent = 'Copy and save this license key. You will need it to activate ' + product + '. Keep it private.';\n      const copy = document.createElement('button');\n      copy.type = 'button';\n      copy.textContent = 'Copy license key';\n      const save = document.createElement('button');\n      save.type = 'button';\n      save.textContent = 'Save license key';\n      const status = document.createElement('p');\n      status.setAttribute('role', 'status');\n      copy.onclick = async () => {\n        try {\n          await navigator.clipboard.writeText(key);\n          status.textContent = 'License key copied.';\n        } catch {\n          const field = document.createElement('textarea');\n          field.value = key;\n          box.appendChild(field);\n          field.select();\n          let copied = false;\n          try { copied = document.execCommand('copy'); } catch {}\n          if (copied) field.remove();\n          status.textContent = copied ? 'License key copied.' : 'Select and copy the key from the field.';\n        }\n      };\n      save.onclick = () => {\n        const blob = new Blob([product + ' license key\\n\\n' + key + '\\n'], { type: 'text/plain' });\n        const href = URL.createObjectURL(blob);\n        const link = document.createElement('a');\n        link.href = href;\n        link.download = product.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-license.txt';\n        box.appendChild(link);\n        link.click();\n        link.remove();\n        setTimeout(() => URL.revokeObjectURL(href), 1000);\n        status.textContent = 'License file saved.';\n      };\n      box.append(message, copy, document.createTextNode(' '), save, status);\n      parent.insertAdjacentElement('afterend', box);\n    }\n  }\n  scan();\n  new MutationObserver(scan).observe(document.body, { childList: true, subtree: true, characterData: true });\n}";

export function withLicenseControls(worker, product, paths) {
  const allowed = new Set(paths);
  return {
    ...worker,
    async fetch(request, env, ctx) {
      const response = await worker.fetch(request, env, ctx);
      if (request.method !== 'GET' || !allowed.has(new URL(request.url).pathname) ||
          response.status !== 200 || !response.headers.get('content-type')?.includes('text/html')) return response;
      const html = await response.text();
      const nonce = crypto.randomUUID().replace(/-/g, '');
      const script = '<script nonce="' + nonce + '">(' + licenseControlsSource + ')(' + JSON.stringify(product).replace(/</g, '\\u003c') + ');</script>';
      const headers = new Headers(response.headers);
      headers.delete('content-length');
      headers.delete('etag');
      headers.set('cache-control', 'no-store');
      headers.set('referrer-policy', 'no-referrer');
      const csp = headers.get('content-security-policy');
      if (csp) {
        const directives = csp.split(';').map(x => x.trim()).filter(Boolean);
        for (const name of ['script-src', 'script-src-elem']) {
          const index = directives.findIndex(x => x.split(/\s+/)[0].toLowerCase() === name);
          if (index >= 0 && (!directives[index].includes("'unsafe-inline'") || /'nonce-/.test(directives[index]))) {
            directives[index] = directives[index].replace(/\s+'none'/g, '') + " 'nonce-" + nonce + "'";
          }
        }
        if (!directives.some(x => x.split(/\s+/)[0].toLowerCase() === 'script-src')) directives.push("script-src 'nonce-" + nonce + "'");
        headers.set('content-security-policy', directives.join('; '));
      }
      const body = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, script + '</body>') : html + script;
      return new Response(body, { status: response.status, headers });
    }
  };
}

