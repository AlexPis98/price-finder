/**
 * Content script — работает и на страницах товаров, и на страницах поиска.
 */

(function() {
  'use strict';

  const PLATFORM = detectPlatform();
  if (!PLATFORM) return;

  const isSearchPage = detectSearchPage();

  if (isSearchPage) {
    extractSearchResult();
  } else {
    extractProduct();
  }

  function detectPlatform() {
    const host = location.hostname.toLowerCase();
    if (host.includes('wildberries')) return 'wildberries';
    if (host.includes('ozon')) return 'ozon';
    if (host.includes('market.yandex')) return 'yandexMarket';
    return null;
  }

  function detectSearchPage() {
    const path = location.pathname.toLowerCase();
    const search = location.search.toLowerCase();
    return path.includes('/search') || path.includes('search.aspx') ||
           search.includes('search=') || search.includes('text=');
  }

  // ========== СТРАНИЦА ПОИСКА ==========

  function extractSearchResult() {
    console.log('[Price Finder] Страница поиска');
    let resolved = false;

    function sendResults(results) {
      if (resolved || !results || results.length === 0) return;
      resolved = true;
      console.log('[Price Finder] Найдено результатов:', results.length);
      chrome.runtime.sendMessage({ type: 'SEARCH_RESULTS', results }).catch(() => {});
    }

    function tryFind() { sendResults(findAllResults()); }
    tryFind();

    const observer = new MutationObserver(() => {
      if (!resolved) tryFind();
    });
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => observer.disconnect(), 10000);
    }

    let pollCount = 0;
    const poll = setInterval(() => {
      if (resolved) { clearInterval(poll); return; }
      tryFind();
      if (++pollCount >= 20) clearInterval(poll);
    }, 500);
  }

  /**
   * Находит ВСЕ товары в поисковой выдаче (до 10 штук).
   */
  function findAllResults() {
    const parsers = {
      wildberries: () => {
        const items = document.querySelectorAll('[class*="product-card"]');
        const results = [];
        for (let i = 0; i < Math.min(items.length, 10); i++) {
          const item = items[i];
          const linkEl = item.querySelector('a[href*="/catalog/"]');
          const nameEl = item.querySelector('span.product-card__name');
          const priceEl = item.querySelector('ins.price__lower-price');
          const price = priceEl ? parsePrice(priceEl.textContent) : null;
          const name = nameEl?.textContent?.replace(/^\/\s*/, '').trim() || '';
          if (price > 0 && name) {
            results.push({ platform: 'wildberries', name, price, url: linkEl?.href || '' });
          }
        }
        return results;
      },

      ozon: () => {
        const tiles = document.querySelectorAll('.tile-root, [data-widget="searchResults"] [data-index]');
        const results = [];
        const count = Math.min(tiles.length || 8, 10);
        for (let i = 0; i < count; i++) {
          const tile = tiles[i];
          const linkEl = tile?.querySelector('a[href*="/product/"]');
          const nameEl = tile?.querySelector('span.tsBody500Medium');
          const priceEl = tile?.querySelector('span.tsHeadline500Medium');
          const price = priceEl ? parsePrice(priceEl.textContent) : null;
          const name = nameEl?.textContent?.trim() || '';
          if (price > 0 && name) {
            results.push({ platform: 'ozon', name, price, url: linkEl?.href || '' });
          }
        }
        return results;
      },

      yandexMarket: () => {
        // Яндекс: data-auto="snippet-title" для каждого товара
        const titles = document.querySelectorAll('span[data-auto="snippet-title"]');
        const links = document.querySelectorAll('a[data-auto="snippet-link"]');
        const prices = document.querySelectorAll('span[class*="ds-text_color_price-term"]');
        const results = [];
        const count = Math.min(titles.length, links.length, prices.length, 10);
        for (let i = 0; i < count; i++) {
          const name = titles[i]?.textContent?.trim() || '';
          const price = prices[i] ? parsePrice(prices[i].textContent) : null;
          const url = links[i]?.href || '';
          if (price > 0 && name) {
            results.push({ platform: 'yandexMarket', name, price, url });
          }
        }
        return results;
      }
    };

    return (parsers[PLATFORM]?.() || []);
  }

  // ========== СТРАНИЦА ТОВАРА ==========

  function extractProduct() {
    console.log('[Price Finder] Страница товара, извлекаю данные');
    let retries = 0;

    function tryExtract() {
      const data = extractProductData();
      if (data && data.price != null) {
        console.log('[Price Finder] Данные товара:', data);
        chrome.storage.local.set({ currentProduct: data });
        chrome.runtime.sendMessage({ type: 'PRODUCT_DATA', data }).catch(() => {});
      } else if (++retries < 10) {
        setTimeout(tryExtract, 500);
      }
    }

    if (document.readyState === 'complete') tryExtract();
    else window.addEventListener('load', tryExtract);
  }

  function extractProductData() {
    switch (PLATFORM) {
      case 'wildberries': return extractWildberries();
      case 'ozon': return extractOzon();
      case 'yandexMarket': return extractYandexMarket();
      default: return null;
    }
  }

  function extractWildberries() {
    const m = location.pathname.match(/\/catalog\/(\d+)/);
    const article = m ? m[1] : null;
    const titleEl = document.querySelector('h1, [class*="productTitle"]');
    const name = titleEl?.textContent?.trim() || '';
    const priceEl = document.querySelector('h2[class*="danger"], [class*="final-price"], [data-link="product_info_price"]');
    const price = priceEl ? parsePrice(priceEl.textContent) : null;
    const imgEl = document.querySelector('img[src*="wbbasket"]');
    const imageUrl = imgEl?.getAttribute('src') || '';
    return { platform: 'wildberries', article, name, price, imageUrl, url: location.href };
  }

  function extractOzon() {
    const m = location.pathname.match(/(\d{5,})\/?$/);
    const article = m ? m[1] : null;
    const titleEl = document.querySelector('h1[class*="Headline"], h1, [class*="pdp"] h1');
    const name = titleEl?.textContent?.trim() || '';
    const priceCardEl = document.querySelector('[class*="tsHeadline600Large"], [class*="Headline600Large"]');
    const priceBaseEl = document.querySelector('[class*="tsHeadline500Medium"], [class*="Headline500Medium"]');
    let price = null, priceBase = null;
    if (priceCardEl) price = parsePrice(priceCardEl.textContent);
    if (priceBaseEl) priceBase = parsePrice(priceBaseEl.textContent);
    if (!price && priceBase) price = priceBase;
    if (!price) {
      const fb = document.querySelector('[data-widget="webPrice"]');
      if (fb) price = parsePrice(fb.textContent);
    }
    const imgEl = document.querySelector('img[elementtiming*="webGallery"], img[src*="ozone.ru"]');
    const imageUrl = imgEl?.getAttribute('src') || '';
    return { platform: 'ozon', article, name, price, priceBase, imageUrl, url: location.href };
  }

  function extractYandexMarket() {
    const m = location.pathname.match(/\/product\/(\d+)/);
    const article = m ? m[1] : null;
    const titleEl = document.querySelector('[data-auto="productCardTitle"], h1[data-additional-zone="title"]');
    const name = titleEl?.textContent?.trim() || '';
    const priceEl = document.querySelector('[class*="price-term"], [data-auto="price"], [class*="ds-text_color_price"]');
    const price = priceEl ? parsePrice(priceEl.textContent) : null;
    const imgEl = document.querySelector('[data-auto="media-viewer-gallery"] img[src*="mds.yandex"], [data-auto="media-viewer"] img[src*="mds.yandex"]');
    const imageUrl = imgEl?.getAttribute('src') || '';
    return { platform: 'yandexMarket', article, name, price, imageUrl, url: location.href };
  }

  function parsePrice(text) {
    if (!text) return null;
    return parseFloat(text.replace(/[^0-9.,\s]/g, '').replace(/\s/g, '').replace(',', '.'));
  }
})();
