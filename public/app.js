// Elements
const dashboardView = document.getElementById('dashboard-view');
const browserView = document.getElementById('browser-view');
const proxyForm = document.getElementById('proxy-form');
const targetUrlInput = document.getElementById('target-url-input');
const browserAddressBar = document.getElementById('browser-address-bar');
const proxyFrame = document.getElementById('proxy-frame');
const frameLoader = document.getElementById('frame-loader');

// Navigation controls
const navHome = document.getElementById('nav-home');
const navBack = document.getElementById('nav-back');
const navForward = document.getElementById('nav-forward');
const navReload = document.getElementById('nav-reload');

// Settings modal
const settingsOverlay = document.getElementById('settings-overlay');
const settingsTriggerDash = document.getElementById('settings-trigger-dash');
const settingsTriggerNav = document.getElementById('settings-trigger-nav');
const settingsClose = document.getElementById('settings-close');
const settingsSave = document.getElementById('settings-save');
const settingsUa = document.getElementById('settings-ua');
const settingsBlockJs = document.getElementById('settings-block-js');
const clearCookiesBtn = document.getElementById('clear-cookies-btn');

// Quick cards
const quickCards = document.querySelectorAll('.quick-card');

/**
 * Utility: Standardizes the URL by prepending http/https protocol if missing.
 */
function cleanUrl(url) {
  url = url.trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) {
    return 'https://' + url;
  }
  return url;
}

/**
 * Load a target URL through the proxy.
 */
function loadProxyUrl(url) {
  const target = cleanUrl(url);
  if (!target) return;

  // Show loader
  frameLoader.classList.add('visible');
  
  // Transition views
  dashboardView.classList.remove('active');
  browserView.classList.add('active');

  // Set frame source
  proxyFrame.src = `/proxy/${target}`;
  browserAddressBar.value = target;
}

/**
 * Return to the dashboard view.
 */
function goHome() {
  browserView.classList.remove('active');
  dashboardView.classList.add('active');
  proxyFrame.src = 'about:blank';
  targetUrlInput.value = '';
  targetUrlInput.focus();
}

// Form Submission Event
proxyForm.addEventListener('submit', (e) => {
  e.preventDefault();
  loadProxyUrl(targetUrlInput.value);
});

// Quick Access Card Click Events
quickCards.forEach(card => {
  card.addEventListener('click', () => {
    const url = card.getAttribute('data-url');
    loadProxyUrl(url);
  });
});

// Address Bar navigation (pressing Enter inside the browser address bar)
browserAddressBar.addEventListener('keypress', (e) => {
  if (e.key === 'Enter') {
    loadProxyUrl(browserAddressBar.value);
    browserAddressBar.blur();
  }
});

// Iframe Event Listeners
proxyFrame.addEventListener('load', () => {
  frameLoader.classList.remove('visible');
  updateAddressBar();
});

/**
 * Read the iframe URL and update the address bar input.
 */
function updateAddressBar() {
  try {
    const frameLocation = proxyFrame.contentWindow.location;
    const path = frameLocation.pathname;
    
    if (path.startsWith('/proxy/')) {
      // The actual browsed site is everything in the path after /proxy/ plus query params
      const actualUrl = path.substring(7) + frameLocation.search;
      browserAddressBar.value = actualUrl;
    }
  } catch (err) {
    // If same-origin is somehow blocked (e.g. redirected to an external non-proxied domain)
    console.error('Could not read iframe location:', err);
  }
}

// Listening for dynamic page updates (Single Page Apps pushing history state)
window.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'PROXY_NAVIGATE') {
    browserAddressBar.value = event.data.url;
  }
});

// Browser Controls
navHome.addEventListener('click', goHome);
navBack.addEventListener('click', () => {
  try {
    proxyFrame.contentWindow.history.back();
  } catch (e) {
    console.error(e);
  }
});
navForward.addEventListener('click', () => {
  try {
    proxyFrame.contentWindow.history.forward();
  } catch (e) {
    console.error(e);
  }
});
navReload.addEventListener('click', () => {
  frameLoader.classList.add('visible');
  try {
    proxyFrame.contentWindow.location.reload();
  } catch (e) {
    // Fallback reload
    proxyFrame.src = proxyFrame.src;
  }
});

// ========================================================
// SETTINGS LOGIC
// ========================================================

/**
 * Open Settings Modal
 */
function openSettings() {
  loadSettingsFromCookies();
  settingsOverlay.classList.add('active');
}

/**
 * Close Settings Modal
 */
function closeSettings() {
  settingsOverlay.classList.remove('active');
}

// Settings Triggers
settingsTriggerDash.addEventListener('click', openSettings);
settingsTriggerNav.addEventListener('click', openSettings);
settingsClose.addEventListener('click', closeSettings);

// Close on clicking overlay background
settingsOverlay.addEventListener('click', (e) => {
  if (e.target === settingsOverlay) {
    closeSettings();
  }
});

/**
 * Write current settings state to a JSON cookie named 'proxy_settings'
 */
function saveSettingsToCookies() {
  const settings = {
    ua: settingsUa.value,
    blockScripts: settingsBlockJs.checked
  };
  
  // Save settings cookie for 1 year, accessible sitewide
  document.cookie = `proxy_settings=${encodeURIComponent(JSON.stringify(settings))}; path=/; max-age=${365 * 24 * 60 * 60}; SameSite=Lax`;
  
  closeSettings();
  
  // If the iframe is currently active, reload it to apply new settings (UA change or script blocking)
  if (browserView.classList.contains('active') && proxyFrame.src !== 'about:blank') {
    frameLoader.classList.add('visible');
    proxyFrame.src = proxyFrame.src;
  }
}

/**
 * Read and apply settings from cookies when modal opens.
 */
function loadSettingsFromCookies() {
  const cookies = document.cookie.split(';');
  let settingsCookie = null;
  
  for (let c of cookies) {
    c = c.trim();
    if (c.startsWith('proxy_settings=')) {
      settingsCookie = c.substring('proxy_settings='.length);
      break;
    }
  }
  
  if (settingsCookie) {
    try {
      const settings = JSON.parse(decodeURIComponent(settingsCookie));
      if (settings.ua) settingsUa.value = settings.ua;
      settingsBlockJs.checked = !!settings.blockScripts;
    } catch (e) {
      console.error('Failed to parse settings cookie', e);
    }
  }
}

// Save Settings Event
settingsSave.addEventListener('click', saveSettingsToCookies);

// Clear Session Cookies Event
clearCookiesBtn.addEventListener('click', async () => {
  if (confirm('Are you sure you want to clear all proxy cookies and reset your session? This will log you out of any proxy-accessed websites.')) {
    try {
      const response = await fetch('/clear-cookies');
      if (response.ok) {
        alert('Proxy cookies and session data cleared successfully!');
        closeSettings();
        if (browserView.classList.contains('active')) {
          goHome();
        }
      } else {
        alert('Failed to clear proxy cookies.');
      }
    } catch (e) {
      console.error(e);
      alert('Error connecting to the proxy server.');
    }
  }
});

// Load settings on startup
loadSettingsFromCookies();
