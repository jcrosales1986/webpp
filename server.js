const express = require('express');
const cheerio = require('cheerio');
const cookie = require('cookie');
const setCookieParser = require('set-cookie-parser');
const mime = require('mime-types');
const path = require('path');

// Disable strict TLS check to bypass firewalls / sites with partial certificate chains
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const app = express();
const PORT = process.env.PORT || 3000;

// Read the raw body as a buffer for all request methods except GET/HEAD
app.use(express.raw({ type: '*/*', limit: '10mb' }));

// Serve frontend static assets from public folder
app.use(express.static(path.join(__dirname, 'public')));

/**
 * Utility: Rewrites relative URLs into absolute ones, then prepends the proxy path.
 */
function rewriteUrl(val, baseUrl) {
  if (!val) return val;
  val = val.trim();
  if (val.startsWith('javascript:') || val.startsWith('#') || val.startsWith('data:')) {
    return val;
  }
  try {
    const absolute = new URL(val, baseUrl).href;
    return `/proxy/${absolute}`;
  } catch (e) {
    return val;
  }
}

/**
 * Utility: Rewrites url(...) links in CSS.
 */
function rewriteCss(cssText, finalUrl) {
  if (!cssText) return cssText;
  return cssText.replace(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g, (match, urlVal) => {
    urlVal = urlVal.trim();
    if (urlVal.startsWith('data:') || urlVal.startsWith('javascript:') || urlVal.startsWith('#')) {
      return match;
    }
    try {
      const absUrl = new URL(urlVal, finalUrl).href;
      return `url('/proxy/${absUrl}')`;
    } catch (e) {
      return match;
    }
  });
}

/**
 * Utility: HTML parser using Cheerio to rewrite HTML elements and inject the API interceptor.
 */
function rewriteHtml(html, finalUrl, blockScripts) {
  const $ = cheerio.load(html);
  const origin = new URL(finalUrl).origin;

  // 1. Rewrite standard links
  $('a').each((_, el) => {
    const href = $(el).attr('href');
    if (href) $(el).attr('href', rewriteUrl(href, finalUrl));
  });

  // 2. Rewrite stylesheets and icons
  $('link').each((_, el) => {
    const href = $(el).attr('href');
    if (href) $(el).attr('href', rewriteUrl(href, finalUrl));
  });

  // 3. Rewrite scripts
  $('script').each((_, el) => {
    if (blockScripts) {
      $(el).remove();
      return;
    }
    const src = $(el).attr('src');
    if (src) $(el).attr('src', rewriteUrl(src, finalUrl));
  });

  // 4. Rewrite images and handle srcset
  $('img').each((_, el) => {
    const src = $(el).attr('src');
    if (src) $(el).attr('src', rewriteUrl(src, finalUrl));

    const srcset = $(el).attr('srcset');
    if (srcset) {
      const rewrittenSrcset = srcset.split(',').map(part => {
        const trimmed = part.trim();
        const spaceIndex = trimmed.indexOf(' ');
        if (spaceIndex === -1) {
          return rewriteUrl(trimmed, finalUrl);
        } else {
          const url = trimmed.substring(0, spaceIndex);
          const size = trimmed.substring(spaceIndex);
          return `${rewriteUrl(url, finalUrl)}${size}`;
        }
      }).join(', ');
      $(el).attr('srcset', rewrittenSrcset);
    }
  });

  // 5. Rewrite iframes and frames
  $('iframe, frame').each((_, el) => {
    const src = $(el).attr('src');
    if (src) $(el).attr('src', rewriteUrl(src, finalUrl));
  });

  // 6. Rewrite form submissions
  $('form').each((_, el) => {
    const action = $(el).attr('action');
    if (action) $(el).attr('action', rewriteUrl(action, finalUrl));
  });

  // 7. Rewrite inline style attributes
  $('[style]').each((_, el) => {
    const style = $(el).attr('style');
    if (style) {
      $(el).attr('style', rewriteCss(style, finalUrl));
    }
  });

  // 8. Rewrite style tags
  $('style').each((_, el) => {
    const cssText = $(el).text();
    if (cssText) {
      $(el).text(rewriteCss(cssText, finalUrl));
    }
  });

  // 9. Inject frontend fetch/XHR interceptor at the top of <head>
  if (!blockScripts) {
    const injectCode = `
(function() {
  const origin = window.location.origin;
  const proxyPrefix = origin + '/proxy/';
  const targetBase = ${JSON.stringify(finalUrl)};
  const targetOrigin = ${JSON.stringify(origin)};

  function resolveUrl(url) {
    if (!url || typeof url !== 'string') return url;
    if (url.startsWith(origin) || url.startsWith('javascript:') || url.startsWith('data:')) {
      return url;
    }
    if (url.startsWith(proxyPrefix)) {
      return url;
    }
    try {
      const absUrl = new URL(url, targetBase).href;
      return proxyPrefix + absUrl;
    } catch(e) {
      return url;
    }
  }

  // Intercept fetch
  const originalFetch = window.fetch;
  window.fetch = function(input, init) {
    if (typeof input === 'string') {
      input = resolveUrl(input);
    } else if (input instanceof Request) {
      const newUrl = resolveUrl(input.url);
      input = new Request(newUrl, input);
    }
    return originalFetch(input, init);
  };

  // Intercept XMLHttpRequest
  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url, ...args) {
    url = resolveUrl(url);
    return originalOpen.apply(this, [method, url, ...args]);
  };

  // Intercept History API
  const originalPushState = history.pushState;
  history.pushState = function(state, title, url) {
    if (url) {
      url = resolveUrl(url);
    }
    return originalPushState.apply(this, [state, title, url]);
  };

  const originalReplaceState = history.replaceState;
  history.replaceState = function(state, title, url) {
    if (url) {
      url = resolveUrl(url);
    }
    return originalReplaceState.apply(this, [state, title, url]);
  };

  // Notify parent dashboard of dynamic navigation (e.g. Single Page Apps)
  function notifyParent() {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({
        type: 'PROXY_NAVIGATE',
        url: window.location.pathname.replace('/proxy/', '') + window.location.search
      }, '*');
    }
  }

  let currentUrl = window.location.href;
  setInterval(() => {
    if (window.location.href !== currentUrl) {
      currentUrl = window.location.href;
      notifyParent();
    }
  }, 500);

  window.addEventListener('DOMContentLoaded', notifyParent);
})();
    `;
    $('head').prepend(`<script>${injectCode}</script>`);
  }

  return $.html();
}

/**
 * Utility: Scopes cookie paths to /proxy/<origin>/ so that site cookies don't clash on localhost.
 */
function rewriteSetCookie(cookieStr, finalUrlStr) {
  const targetUrl = new URL(finalUrlStr);
  const targetOrigin = targetUrl.origin;
  const parsed = setCookieParser.parseString(cookieStr);
  if (!parsed.name) return [cookieStr];

  let newCookieStr = `${parsed.name}=${parsed.value}`;
  if (parsed.expires) newCookieStr += `; Expires=${parsed.expires.toUTCString()}`;
  if (parsed.maxAge) newCookieStr += `; Max-Age=${parsed.maxAge}`;

  const originalPath = parsed.path || '/';
  let newPath = `/proxy/${targetOrigin}${originalPath}`;
  // Normalize extra slashes, e.g. /proxy/https://site//path -> /proxy/https://site/path
  newPath = newPath.replace(/([^:]\/)\/+/g, '$1');

  newCookieStr += `; Path=${newPath}`;
  
  if (parsed.httpOnly) newCookieStr += `; HttpOnly`;
  // We keep Secure if requested, although for localhost testing browsers might omit it 
  // unless we're on https or localhost. Localhost is generally treated as secure context.
  if (parsed.secure) newCookieStr += `; Secure`;
  if (parsed.sameSite) newCookieStr += `; SameSite=${parsed.sameSite}`;

  return [newCookieStr];
}

/**
 * Utility: Cleans referrer headers for outgoing proxy requests.
 */
function rewriteReferer(refererVal, proxyHost) {
  if (!refererVal) return refererVal;
  const prefixHttp = `http://${proxyHost}/proxy/`;
  const prefixHttps = `https://${proxyHost}/proxy/`;
  if (refererVal.startsWith(prefixHttp)) {
    return refererVal.substring(prefixHttp.length);
  }
  if (refererVal.startsWith(prefixHttps)) {
    return refererVal.substring(prefixHttps.length);
  }
  return refererVal;
}

// Core proxy route for all HTTP methods (GET, POST, PUT, DELETE, etc.)
app.all('/proxy/:url(*)', async (req, res) => {
  let targetUrl = req.params.url;
  if (!targetUrl) {
    return res.status(400).send('Missing target URL');
  }

  // Enforce protocol if missing
  if (!/^https?:\/\//i.test(targetUrl)) {
    targetUrl = 'https://' + targetUrl;
  }

  // Restore query parameters from req.url
  const queryIndex = req.url.indexOf('?');
  if (queryIndex !== -1) {
    targetUrl += req.url.substring(queryIndex);
  }

  // Parse settings from frontend cookies
  let userAgent = req.headers['user-agent'];
  let blockScripts = false;
  let cookieHeader = req.headers.cookie || '';

  if (cookieHeader) {
    try {
      const parsedCookies = cookie.parse(cookieHeader);
      if (parsedCookies.proxy_settings) {
        const settings = JSON.parse(parsedCookies.proxy_settings);
        
        // Map User-Agent settings
        if (settings.ua) {
          if (settings.ua === 'chrome') {
            userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
          } else if (settings.ua === 'firefox') {
            userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/119.0';
          } else if (settings.ua === 'safari') {
            userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
          } else if (settings.ua === 'mobile') {
            userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
          }
        }
        
        if (settings.blockScripts) {
          blockScripts = true;
        }
      }

      // Remove the proxy control cookie so it is not forwarded to the target site
      delete parsedCookies.proxy_settings;
      cookieHeader = Object.entries(parsedCookies)
        .map(([name, val]) => cookie.serialize(name, val))
        .join('; ');
    } catch (e) {
      console.error('Error parsing proxy_settings cookie:', e);
    }
  }

  // Construct headers to send to target server
  const outgoingHeaders = {};
  for (const [key, value] of Object.entries(req.headers)) {
    const lKey = key.toLowerCase();
    if (
      lKey === 'host' ||
      lKey === 'connection' ||
      lKey === 'accept-encoding' ||
      lKey === 'cookie' ||
      lKey === 'content-length'
    ) {
      continue;
    }

    if (lKey === 'referer' || lKey === 'origin') {
      outgoingHeaders[key] = rewriteReferer(value, req.headers.host);
    } else {
      outgoingHeaders[key] = value;
    }
  }

  if (cookieHeader) {
    outgoingHeaders['cookie'] = cookieHeader;
  }
  if (userAgent) {
    outgoingHeaders['user-agent'] = userAgent;
  }

  const fetchOptions = {
    method: req.method,
    headers: outgoingHeaders,
    redirect: 'follow',
  };

  // Attach body for writing operations
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.body && req.body.length > 0) {
    fetchOptions.body = req.body;
  }

  try {
    const response = await fetch(targetUrl, fetchOptions);
    const finalUrl = response.url || targetUrl;
    const contentType = response.headers.get('content-type') || '';

    // Set HTTP status code
    res.status(response.status);

    // Forward response headers with exemptions
    response.headers.forEach((value, key) => {
      const lKey = key.toLowerCase();
      if (
        lKey === 'content-security-policy' ||
        lKey === 'content-security-policy-report-only' ||
        lKey === 'x-frame-options' ||
        lKey === 'access-control-allow-origin' ||
        lKey === 'access-control-allow-headers' ||
        lKey === 'access-control-allow-methods' ||
        lKey === 'access-control-allow-credentials' ||
        lKey === 'clear-site-data' ||
        lKey === 'content-encoding' ||
        lKey === 'transfer-encoding' ||
        lKey === 'content-length'
      ) {
        return;
      }
      res.setHeader(key, value);
    });

    // Copy cookies using getSetCookie
    const setCookieHeaders = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    for (const setCookieVal of setCookieHeaders) {
      const rewritten = rewriteSetCookie(setCookieVal, finalUrl);
      rewritten.forEach(c => res.append('Set-Cookie', c));
    }

    // Set CORS headers for resources
    res.setHeader('Access-Control-Allow-Origin', '*');

    // Parse and rewrite text assets, or stream binary assets directly
    if (contentType.includes('text/html')) {
      const rawHtml = await response.text();
      const processedHtml = rewriteHtml(rawHtml, finalUrl, blockScripts);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(processedHtml);
    } else if (contentType.includes('text/css')) {
      const rawCss = await response.text();
      const processedCss = rewriteCss(rawCss, finalUrl);
      res.setHeader('Content-Type', 'text/css; charset=utf-8');
      res.send(processedCss);
    } else {
      // Stream buffer directly for scripts, images, videos, and fonts
      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      res.send(buffer);
    }
  } catch (error) {
    console.error(`Proxy failure for target: ${targetUrl}`, error);
    res.status(500).send(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Proxy Connection Error</title>
        <style>
          body {
            background-color: #0d0d12;
            color: #f3f4f6;
            font-family: 'Inter', system-ui, sans-serif;
            display: flex;
            align-items: center;
            justify-content: center;
            height: 100vh;
            margin: 0;
          }
          .container {
            text-align: center;
            background: rgba(255, 255, 255, 0.02);
            border: 1px solid rgba(255, 255, 255, 0.08);
            padding: 3rem;
            border-radius: 16px;
            box-shadow: 0 8px 32px rgba(0, 0, 0, 0.5);
            max-width: 500px;
          }
          h1 {
            color: #f87171;
            margin-top: 0;
            font-size: 1.8rem;
            text-shadow: 0 0 15px rgba(248, 113, 113, 0.15);
          }
          p {
            color: #9ca3af;
            line-height: 1.6;
            font-size: 0.95rem;
          }
          .url {
            font-family: monospace;
            background: rgba(0, 0, 0, 0.35);
            padding: 0.6rem 1rem;
            border-radius: 8px;
            word-break: break-all;
            margin: 1.5rem 0;
            border: 1px solid rgba(255, 255, 255, 0.05);
            font-size: 0.85rem;
            color: #a78bfa;
          }
          .btn {
            display: inline-block;
            background: linear-gradient(135deg, #6366f1, #a855f7);
            color: white;
            text-decoration: none;
            padding: 0.75rem 1.75rem;
            border-radius: 8px;
            font-weight: 600;
            transition: all 0.2s ease;
            border: none;
            cursor: pointer;
            box-shadow: 0 4px 10px rgba(99, 102, 241, 0.25);
          }
          .btn:hover {
            transform: translateY(-2px);
            box-shadow: 0 4px 15px rgba(168, 85, 247, 0.4);
          }
        </style>
      </head>
      <body>
        <div class="container">
          <h1>Connection Failed</h1>
          <p>Aether Proxy was unable to connect to the requested website. Please verify the URL and check if the site is currently online.</p>
          <div class="url">${targetUrl}</div>
          <p style="font-size: 0.8rem; color: #6b7280; margin-bottom: 2rem;">Reason: ${error.message}</p>
          <button class="btn" onclick="window.location.reload()">Retry Connection</button>
        </div>
      </body>
      </html>
    `);
  }
});

// Clear cookies route
app.get('/clear-cookies', (req, res) => {
  res.setHeader('Clear-Site-Data', '"cookies"');
  res.status(200).send('Session cleared');
});

// Start listening
app.listen(PORT, () => {
  console.log(`==================================================`);
  console.log(`  Aether Web Proxy running at http://localhost:${PORT}`);
  console.log(`==================================================`);
});
