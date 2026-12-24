(function () {
  'use strict';

  let listenersAttached = false;
  let lastSelectionSignature = '';
  let readyPublished = false;

  function normalizeText(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value.trim();
    if (Array.isArray(value)) return value.map(normalizeText).filter(Boolean).join('\n').trim();
    if (typeof value === 'object') return normalizeText(value.text || value.value || value.selection || value.data || '');
    return String(value).trim();
  }

  function hashString(value) {
    let hash = 2166136261;
    const text = String(value || '');
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16);
  }

  function callMethod(name, args, timeoutMs) {
    return new Promise(resolve => {
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), timeoutMs || 1500);
      const legacy = () => {
        try {
          if (!window.Asc || !window.Asc.plugin || typeof window.Asc.plugin.executeMethod !== 'function') {
            finish(null); return;
          }
          window.Asc.plugin.executeMethod(name, args || [], result => finish(result));
        } catch (error) {
          finish(null);
        }
      };
      try {
        if (window.Editor && typeof window.Editor[name] === 'function') {
          const result = window.Editor[name].apply(window.Editor, args || []);
          if (result && typeof result.then === 'function') result.then(finish).catch(legacy);
          else finish(result);
        } else {
          legacy();
        }
      } catch (error) {
        legacy();
      }
    });
  }

  async function getSelection() {
    const text = normalizeText(await callMethod('GetSelectedText', [], 800));
    if (text) return {kind: 'text', selectionType: 'text', text: text, image: null};
    const rawType = await callMethod('GetSelectionType', [], 800);
    const selectionType = String(rawType || '').trim().toLowerCase();
    if (selectionType === 'drawing') {
      const image = await callMethod('GetImageDataFromSelection', [], 1800);
      if (image && typeof image.src === 'string' && image.src) {
        return {
          kind: 'image',
          selectionType: 'drawing',
          text: '',
          image: {
            src: image.src,
            width: Number(image.width || 0) || 0,
            height: Number(image.height || 0) || 0
          }
        };
      }
    }
    return {kind: 'none', selectionType: selectionType || 'none', text: '', image: null};
  }

  function selectionSignature(selection) {
    if (!selection || selection.kind === 'none') return '';
    if (selection.kind === 'image' && selection.image && selection.image.src) {
      return `img:${hashString(selection.image.src)}:${selection.image.width}x${selection.image.height}`;
    }
    if (selection.kind === 'text' && selection.text) return `txt:${hashString(selection.text)}:${selection.text.length}`;
    return '';
  }

  function publish(command, data) {
    const payload = {command: command, data: data || {}};
    try {
      const gateway = window.parent && window.parent.Common && window.parent.Common.Gateway;
      if (gateway && typeof gateway.sendInfo === 'function') gateway.sendInfo(payload);
    } catch (error) {
      // Outer-page postMessage below is the fallback bridge.
    }
    try {
      window.top.postMessage(JSON.stringify({type: 'onlyoffice-ai-selection', command: command, data: data || {}}), '*');
    } catch (error) {
      // Editor works normally without the bridge.
    }
  }

  async function publishSelection(requestId, force) {
    const selection = await getSelection();
    const signature = selectionSignature(selection);
    if (!force && (!signature || signature === lastSelectionSignature)) return;
    if (signature) lastSelectionSignature = signature;
    publish('aiSelection', {
      kind: selection.kind,
      selectionType: selection.selectionType,
      text: selection.text,
      image: selection.image,
      requestId: typeof requestId === 'string' ? requestId : ''
    });
  }

  function parseCommand(value) {
    let payload = value;
    for (let depth = 0; depth < 4; depth += 1) {
      if (typeof payload === 'string') {
        try { payload = JSON.parse(payload); } catch (error) { return null; }
      }
      if (payload && payload.command) return payload;
      if (payload && payload.data && typeof payload.data === 'object') {
        payload = payload.data;
        continue;
      }
      return null;
    }
    return payload && payload.command ? payload : null;
  }

  async function handleCommand(value) {
    const payload = parseCommand(value);
    if (!payload) return;
    if (payload.command === 'aiGetSelection') {
      const rawId = payload.data && typeof payload.data === 'object' ? payload.data.requestId : payload.data;
      await publishSelection(typeof rawId === 'string' ? rawId : '', true);
    }
  }

  function attachListeners() {
    if (listenersAttached) return;
    listenersAttached = true;
    try { window.Asc.plugin.onExternalPluginMessage = handleCommand; } catch (error) { /* optional API */ }
    try {
      if (window.parent && window.parent.Common && window.parent.Common.Gateway) {
        window.parent.Common.Gateway.on('internalcommand', handleCommand);
      }
    } catch (error) {
      // serviceCommand still works through the Gateway bridge above.
    }
  }

  if (window.Asc && window.Asc.plugin) {
    window.Asc.plugin.init = function () {
      attachListeners();
      setTimeout(() => publishSelection('', false), 120);
      if (!readyPublished) {
        readyPublished = true;
        setTimeout(() => publish('aiPluginReady', {ready: true}), 60);
      }
    };
  }
})();
