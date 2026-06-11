/**
 * Popup — главный UI расширения.
 */

(function() {
  'use strict';

  const DOM = {
    loading: document.getElementById('loadingState'),
    error: document.getElementById('errorState'),
    noData: document.getElementById('noDataState'),
    currentProduct: document.getElementById('currentProduct'),
    comparison: document.getElementById('comparison'),
    resultsList: document.getElementById('resultsList'),
    refreshBtn: document.getElementById('refreshBtn'),
    clearCacheBtn: document.getElementById('clearCacheBtn'),
    keywordInput: document.getElementById('keywordInput'),
    keywordApplyBtn: document.getElementById('keywordApplyBtn'),
  };

  let currentProduct = null;

  const PLATFORMS = {
    wildberries: { name: 'Wildberries', color: '#cb11ab', icon: '🟣' },
    ozon: { name: 'Ozon', color: '#005bff', icon: '🔵' },
    yandexMarket: { name: 'Яндекс.Маркет', color: '#fc3f1d', icon: '🟠' },
  };

  init();

  function init() {
    DOM.refreshBtn.addEventListener('click', refresh);
    DOM.clearCacheBtn.addEventListener('click', clearCache);
    DOM.keywordApplyBtn.addEventListener('click', () => searchWithKeyword());
    DOM.keywordInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') searchWithKeyword();
    });
    loadProduct();
  }

  function searchWithKeyword() {
    if (!currentProduct) return;
    const keyword = DOM.keywordInput.value.trim();
    currentProduct.keyword = keyword || '';
    searchAlternatives(currentProduct);
  }

  async function loadProduct() {
    showState('loading');

    let retries = 0;
    const maxRetries = 12;

    while (retries < maxRetries) {
      const result = await chrome.storage.local.get('currentProduct');
      currentProduct = result.currentProduct;

      if (currentProduct) {
        console.log('[Price Finder] Данные товара:', currentProduct);
        renderProduct(currentProduct);
        // Запускаем поиск на других площадках
        searchAlternatives(currentProduct);
        return;
      }

      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id && tab.url) {
          const host = new URL(tab.url).hostname;
          const supported = host.includes('wildberries') || host.includes('ozon') || host.includes('market.yandex');

          if (!supported) {
            showState('noData');
            return;
          }

          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['content/content.js']
          }).catch(() => {});
        }
      } catch (e) {}

      await new Promise(r => setTimeout(r, 500));
      retries++;
    }

    showState('error');
  }

  function renderProduct(product) {
    const platform = PLATFORMS[product.platform] || { name: product.platform || 'магазин', icon: '🌐' };

    let priceHtml = '';

    if (product.platform === 'ozon' && product.price && product.priceBase && product.price !== product.priceBase) {
      // Ozon: показываем обе цены
      priceHtml = `
        <div style="display:flex; align-items:baseline; gap:8px; flex-wrap:wrap;">
          <div class="product-price" style="font-size:22px;">${formatPrice(product.price)} ₽</div>
          <span class="product-price-badge" style="background:#e8f5e9;color:#2e7d32;">с картой Ozon</span>
        </div>
        <div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">
          без карты: <span style="text-decoration:line-through;">${formatPrice(product.priceBase)} ₽</span>
        </div>`;
    } else {
      priceHtml = `<div class="product-price">${formatPrice(product.price)} ₽</div>`;
    }

    DOM.currentProduct.innerHTML = `
      <div class="product-info">
        ${product.imageUrl
          ? `<img src="${product.imageUrl}" class="product-thumb" alt="" onerror="this.style.display='none'">`
          : `<div class="product-thumb" style="background:var(--border);display:flex;align-items:center;justify-content:center;font-size:24px;">📦</div>`}
        <div class="product-details">
          <div class="product-platform">${platform.icon} ${platform.name}</div>
          <div class="product-name" title="${escapeHtml(product.name)}">${escapeHtml(product.name)}</div>
          ${product.article ? `<div class="product-article">Арт: ${product.article}</div>` : ''}
          ${priceHtml}
        </div>
      </div>
    `;

    showState(null);
  }

  /**
   * Ищет товар на других площадках через background worker.
   */
  async function searchAlternatives(product) {
    DOM.comparison.classList.remove('hidden');
    DOM.resultsList.innerHTML = `
      <div class="no-results" id="searchStatus">
        🔍 Ищу на других площадках...<br>
        <span style="font-size:11px;color:var(--text-secondary);display:block;margin-top:6px;">
          Открываю поиск с полным названием, если не найдётся —<br>буду убирать слова по одному
        </span>
      </div>`;

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'SEARCH_ALTERNATIVES',
        data: product
      });

      if (response?.results?.length > 0) {
        renderAlternatives(response.results, product);
      } else {
        DOM.resultsList.innerHTML = `
          <div class="no-results">
            😕 Не найдено на других площадках<br>
            <span style="font-size:11px;color:var(--text-secondary);">Попробуйте другой товар или обновите</span>
          </div>`;
      }
    } catch (e) {
      console.error('[Price Finder] Ошибка поиска:', e);
      DOM.resultsList.innerHTML = `
        <div class="no-results">
          ⚠️ Ошибка поиска: ${escapeHtml(e.message)}<br>
          <span style="font-size:11px;color:var(--text-secondary);">Нажмите ⟳ для повтора</span>
        </div>`;
    }
  }

  /**
   * Отображает найденные альтернативы.
   */
  function renderAlternatives(results, currentProduct) {
    const currentPrice = currentProduct.price || 0;
    const minPrice = Math.min(...results.map(r => r.price || Infinity));

    DOM.resultsList.innerHTML = '';

    for (const alt of results) {
      const plat = PLATFORMS[alt.platform] || { name: alt.platform, icon: '🌐' };
      const diff = currentPrice - (alt.price || 0);
      const isBest = alt.price === minPrice;

      const item = document.createElement('div');
      item.className = `result-item ${isBest ? 'best' : ''}`;
      if (alt.url) item.style.cursor = 'pointer';

      let diffHtml = '';
      if (diff > 0) {
        diffHtml = `<div class="result-diff savings">− ${formatPrice(diff)} ₽ 👈 дешевле</div>`;
      } else if (diff < 0) {
        diffHtml = `<div class="result-diff cost-more">+ ${formatPrice(Math.abs(diff))} ₽ дороже</div>`;
      } else {
        diffHtml = '<div class="result-diff">= та же цена</div>';
      }

      item.innerHTML = `
        <div class="result-info">
          <div class="result-platform">${plat.icon} ${plat.name}</div>
          <div class="result-name" title="${escapeHtml(alt.name)}">${escapeHtml(alt.name)}</div>
          ${alt.article ? `<div class="result-match">Арт: ${alt.article}</div>` : ''}
        </div>
        <div class="result-price-block">
          <div class="result-price ${isBest ? 'best-price' : ''}">
            ${formatPrice(alt.price)} ₽
          </div>
          ${diffHtml}
        </div>
      `;

      if (alt.url) {
        item.addEventListener('click', () => window.open(alt.url, '_blank'));
      }

      DOM.resultsList.appendChild(item);
    }
  }

  async function refresh() {
    await chrome.storage.local.remove('currentProduct');
    // Очищаем кеш
    try { await chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' }); } catch (e) {}
    currentProduct = null;
    DOM.comparison.classList.add('hidden');
    loadProduct();
  }

  async function clearCache() {
    refresh();
  }

  function showState(state) {
    DOM.loading?.classList.add('hidden');
    DOM.error?.classList.add('hidden');
    DOM.noData?.classList.add('hidden');

    if (state === 'loading') DOM.loading?.classList.remove('hidden');
    else if (state === 'error') DOM.error?.classList.remove('hidden');
    else if (state === 'noData') DOM.noData?.classList.remove('hidden');
  }

  function formatPrice(n) {
    if (n == null) return '—';
    return Math.round(n).toLocaleString('ru-RU');
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
})();
