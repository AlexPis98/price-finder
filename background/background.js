/**
 * Background service worker.
 * Ищет товары на других площадках методом прогрессивного усечения запроса.
 *
 * Алгоритм:
 * 1. Из названия товара выделяем ключевые слова (бренд, модель, тип)
 * 2. Открываем вкладку с поиском по полному запросу
 * 3. Если content script не нашёл результат — убираем последнее слово и повторяем
 * 4. И так, пока не найдём или не кончатся слова
 */

let pendingSearches = {};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message.type) {
    case 'SEARCH_ALTERNATIVES':
      handleSearch(message.data, sendResponse);
      return true;

    case 'SEARCH_RESULTS':
      if (sender.tab) handleSearchResults(sender.tab.id, message.results);
      return false;

    case 'PRODUCT_DATA':
      if (sender.tab) handleProductFromTab(sender.tab.id, message.data);
      return false;

    case 'CLEAR_CACHE':
      sendResponse({ ok: true });
      return false;

    default:
      return false;
  }
});

/**
 * Запускает поиск на других площадках.
 */
async function handleSearch(product, sendResponse) {
  if (!product || !product.name) {
    sendResponse({ error: 'Нет данных', results: [] });
    return;
  }

  const searchId = `search_${Date.now()}`;
  const platformsToSearch = ['wildberries', 'ozon', 'yandexMarket'].filter(p => p !== product.platform);

  pendingSearches[searchId] = {
    sendResponse,
    results: [],
    remaining: platformsToSearch.length,
    tabs: [],
    productName: product.name,
    keyword: product.keyword || ''  // важное слово от пользователя
  };

  for (const platform of platformsToSearch) {
    progressiveSearch(searchId, platform, product);
  }

  setTimeout(() => finalizeSearch(searchId), 30000);
}

/**
 * Прогрессивный поиск: пробует запрос, усекая слова до первого результата.
 */
async function progressiveSearch(searchId, platform, product) {
  const state = pendingSearches[searchId];
  if (!state) return;

  const keyword = state.keyword || '';

  // Строим ключевые слова из названия (без важного слова)
  const keywords = extractKeywords(product.name).filter(k => k.toLowerCase() !== keyword.toLowerCase());
  if (keywords.length === 0 && !keyword) {
    state.remaining--;
    return;
  }

  // Пробуем последовательно: все слова, без последнего, без двух и т.д.
  // Важное слово ВСЕГДА в начале запроса
  for (let len = keywords.length; len >= 0; len--) {
    const parts = [];
    if (keyword) parts.push(keyword);
    if (len > 0) parts.push(...keywords.slice(0, len));
    const query = parts.join(' ');

    if (!query) continue;

    const searchUrl = buildSearchUrl(platform, query);
    const tabId = await tryOpenTab(searchUrl);
    if (!tabId) continue;

    state.tabs.push({ tabId, platform, query, iteration: keywords.length - len });

    // Ждём, пока content script обработает страницу поиска
    const found = await waitForTabResult(searchId, tabId, 8000);

    if (found) {
      // Успех! Закрываем лишние вкладки и выходим
      console.log(`[Price Finder] Нашёл на ${platform} по запросу "${query}"`);
      return;
    } else {
      // Не нашлось — закрываем таб и пробуем короче
      closeTab(tabId);
      removeTabFromState(searchId, tabId);
    }
  }

  // Все итерации перебрали — ничего не нашли
  console.log(`[Price Finder] ${platform}: ничего не найдено`);
  state.remaining--;
  if (state.remaining <= 0) finalizeSearch(searchId);
}

/**
 * Открывает вкладку с поисковым URL и форсированно внедряет content script.
 */
function tryOpenTab(url) {
  return new Promise(resolve => {
    chrome.tabs.create({ url, active: false, index: 0 }, tab => {
      if (chrome.runtime.lastError) {
        console.warn('[Price Finder] Ошибка создания вкладки:', chrome.runtime.lastError.message);
        resolve(null);
        return;
      }

      // Ждём загрузки страницы и форсированно внедряем content script
      const listener = (tabId, changeInfo) => {
        if (tabId === tab.id && changeInfo.status === 'complete') {
          chrome.tabs.onUpdated.removeListener(listener);
          // Инжектим content script принудительно (на случай если маска не сработала)
          chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['content/content.js']
          }).catch(err => {
            // Если не получилось — не страшно, может маска уже сработала
            console.log('[Price Finder] Инъекция на всякий случай:', err.message);
          });
          resolve(tab.id);
        }
      };

      // Тайм-аут на случай если страница не загрузилась
      setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(tab.id);
      }, 10000);

      chrome.tabs.onUpdated.addListener(listener);
    });
  });
}

/**
 * Ждёт, пока content script пришлёт данные из этой вкладки.
 */
function waitForTabResult(searchId, tabId, timeoutMs) {
  return new Promise(resolve => {
    const timeout = setTimeout(() => {
      cleanup();
      resolve(null);
    }, timeoutMs);

    const listener = (msg, sender) => {
      if (msg.type === 'PRODUCT_DATA' && sender.tab?.id === tabId) {
        const data = msg.data;
        if (data && data.price != null && data.price > 0) {
          cleanup();
          resolve({ ...data, isMatch: true });
        }
      }
    };

    const cleanup = () => {
      clearTimeout(timeout);
      chrome.runtime.onMessage.removeListener(listener);
    };

    // Сохраняем cleanup для этой вкладки
    const state = pendingSearches[searchId];
    if (state) {
      state.cleanups = state.cleanups || {};
      state.cleanups[tabId] = cleanup;
    }

    chrome.runtime.onMessage.addListener(listener);
  });
}

/**
 * Обрабатывает данные от content script (для случая, когда данные пришли
 * раньше, чем их ждёт waitForTabResult — через глобальный listener).
 */
function handleProductFromTab(tabId, data) {
  for (const [searchId, state] of Object.entries(pendingSearches)) {
    const tabInfo = state.tabs?.find(t => t.tabId === tabId);
    if (tabInfo) {
      if (data && data.price != null && data.price > 0) {
        data.platform = tabInfo.platform;
        data.isMatch = true;
        state.results.push(data);
        console.log(`[Price Finder] Получен результат с ${tabInfo.platform}: ${data.price}₽`);
      }

      closeTab(tabId);
      removeTabFromState(searchId, tabId);
      state.remaining--;

      if (state.cleanups?.[tabId]) {
        state.cleanups[tabId]();
        delete state.cleanups[tabId];
      }

      if (state.remaining <= 0) finalizeSearch(searchId);
      break;
    }
  }
}

/**
 * Обрабатывает МНОЖЕСТВЕННЫЕ результаты поиска (SEARCH_RESULTS).
 * Выбирает лучший по соответствию названия оригинальному товару.
 */
function handleSearchResults(tabId, results) {
  for (const [searchId, state] of Object.entries(pendingSearches)) {
    const tabInfo = state.tabs?.find(t => t.tabId === tabId);
    if (tabInfo && results?.length > 0) {
      const originalName = state.productName || '';
      const keyword = state.keyword || '';

      // Оцениваем каждый результат
      const scored = results.map(r => ({
        ...r,
        score: scoreMatch(originalName, r.name || '', keyword),
        platform: tabInfo.platform
      }));

      // Сортируем: сначала по score (высокий = лучше), потом по цене (низкая = лучше)
      scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return (a.price || Infinity) - (b.price || Infinity);
      });

      // Берём лучший (с хорошим score)
      // Если есть важное слово — только результаты с совпадением
      const best = scored.find(s => s.score >= 0.3) ||
                   (keyword ? null : scored[0]);

      if (best) {
        best.isMatch = true;
        state.results.push(best);
        console.log(`[Price Finder] ${tabInfo.platform}: выбран "${best.name}" за ${best.price}₽ (score: ${best.score.toFixed(2)})`);

        // Только при найденном результате — закрываем таб и уменьшаем счётчик
        closeTab(tabId);
        removeTabFromState(searchId, tabId);
        state.remaining--;

        if (state.cleanups?.[tabId]) {
          state.cleanups[tabId]();
          delete state.cleanups[tabId];
        }

        if (state.remaining <= 0) finalizeSearch(searchId);
      } else {
        console.log(`[Price Finder] ${tabInfo.platform}: ни один результат не содержит "${keyword}", продолжаю поиск`);
        // НЕ закрываем таб и НЕ уменьшаем remaining — progressiveSearch сам продолжит
      }
      break;
    }
  }
}

/**
 * Оценивает похожесть названия найденного товара на оригинальное.
 * Учитывает: бренд, модель, ключевые характеристики, важное слово.
 */
function scoreMatch(original, found, keyword) {
  if (!original || !found) return 0;

  const o = original.toLowerCase();
  const f = found.toLowerCase();

  // Важное слово от пользователя: если указано — обязательно
  if (keyword) {
    const kw = keyword.toLowerCase();
    // Сравниваем по корню слова (учитываем русские окончания)
    // "профессиональный" → "профессиональн" — ищем корень в названии
    if (!wordStemMatch(kw, f)) return 0;
    const baseScore = 0.3;
    const extraScore = scoreByAttributes(o, f);
    return baseScore + extraScore * 0.7;
  }

  return scoreByAttributes(o, f);
}

/**
 * Проверяет, содержится ли корень важного слова в названии.
 * Учитывает русские окончания: -ый/-ая/-ое/-ые, -ий/-яя/-ее, -ой
 * "профессиональный" → ищет "профессиональн" в названии
 */
function wordStemMatch(keyword, foundName) {
  // Точное совпадение
  if (foundName.includes(keyword)) return true;

  // Отрезаем русские окончания прилагательных
  const endings = ['ая', 'ое', 'ые', 'ый', 'ий', 'ой', 'яя', 'ее', 'ые', 'ого', 'ому', 'ым', 'ом',
                   'ой', 'ую', 'ою', 'ые', 'ых', 'ыми',
                   'его', 'ему', 'ем', 'её', 'ею'];

  let stem = keyword;
  for (const ending of endings) {
    if (stem.endsWith(ending)) {
      stem = stem.slice(0, -ending.length);
      break;
    }
  }

  if (stem.length < 3) return false; // слишком короткий корень

  // Ищем корень в названии
  return foundName.includes(stem);
}

/**
 * Базовая оценка по атрибутам (без важного слова).
 */
function scoreByAttributes(o, f) {
  // Точное совпадение
  if (o === f) return 1.0;
  if (f.includes(o) || o.includes(f)) return 0.9;

  // Извлекаем ключевые атрибуты
  const attributes = extractAttributes(o);

  let matched = 0;
  for (const attr of attributes) {
    if (f.includes(attr)) matched++;
  }

  if (attributes.length === 0) return 0.2;
  return matched / attributes.length;
}

/**
 * Извлекает ключевые атрибуты из названия: бренды, модели, числа, спецификации.
 * "Защитное стекло на Айфон 17/16 Pro REMAX GL-27, 3D, 9H"
 * → ["remax", "gl-27", "3d", "9h", "17", "16", "pro"]
 */
function extractAttributes(name) {
  const lower = name.toLowerCase();

  const specs = [];

  // Известные бренды
  const brands = ['remax', 'samsung', 'apple', 'xiaomi', 'huawei', 'honor',
                  'realme', 'oneplus', 'google', 'sony', 'lg', 'nokia',
                  'asus', 'lenovo', 'hp', 'dell', 'acer', 'msi', 'gigabyte'];

  for (const b of brands) {
    if (lower.includes(b)) specs.push(b);
  }

  // Модельные номера: GL-27, GL27, GTX, RTX, и т.д.
  const modelMatches = lower.match(/[a-z]+[-]?\d+[a-z0-9]*/g);
  if (modelMatches) specs.push(...modelMatches);

  // Числовые характеристики: 27", 240гц, 9h, 3d
  const numSpecs = lower.match(/\d+\s*(?:дюйм|гц|hz|h|x|d|к|gb|tb|mp)/g);
  if (numSpecs) specs.push(...numSpecs);

  // Ключевые слова-модификаторы
  const modifiers = ['про', 'pro', 'max', 'ultra', 'plus', 'mini', 'lite', 'air',
                     'oled', 'ips', 'amoled', 'nano', 'cell'];
  for (const m of modifiers) {
    if (lower.includes(m)) specs.push(m);
  }

  // Уникальные значимые слова длиной > 3 (исключая стоп-слова)
  const stopWords = ['защитное', 'стекло', 'на', 'для', 'айфон', 'iphone', 'противоударное',
                     'премиальное', 'усиленное', 'медицинского', 'суперпрозрачное',
                     'олеофобное', 'качество', 'цвет', 'черный', 'белый',
                     'стекла', 'чехол', 'чехла', 'пленка', 'плёнка'];

  const words = lower.split(/[\s,\/]+/);
  for (const w of words) {
    if (w.length > 3 && !stopWords.includes(w) && !specs.includes(w)) {
      specs.push(w);
    }
  }

  return [...new Set(specs)]; // уникальные
}

function removeTabFromState(searchId, tabId) {
  const state = pendingSearches[searchId];
  if (!state) return;
  state.tabs = state.tabs.filter(t => t.tabId !== tabId);
}

function closeTab(tabId) {
  try { chrome.tabs.remove(tabId); } catch (e) {}
}

/**
 * Финализирует поиск и отправляет результаты popup.
 */
function finalizeSearch(searchId) {
  const state = pendingSearches[searchId];
  if (!state) return;

  // Закрываем оставшиеся вкладки и чистим слушатели
  for (const t of state.tabs || []) {
    closeTab(t.tabId);
    if (state.cleanups?.[t.tabId]) {
      state.cleanups[t.tabId]();
    }
  }

  state.results.sort((a, b) => (a.price || Infinity) - (b.price || Infinity));
  state.sendResponse({ results: state.results });

  delete pendingSearches[searchId];
}

// ========== ПОСТРОЕНИЕ URL И КЛЮЧЕВЫХ СЛОВ ==========

/**
 * Строит поисковый URL для площадки.
 */
function buildSearchUrl(platform, query) {
  const encoded = encodeURIComponent(query);
  switch (platform) {
    case 'wildberries':
      return `https://www.wildberries.ru/catalog/0/search.aspx?search=${encoded}`;
    case 'ozon':
      return `https://www.ozon.ru/search/?text=${encoded}`;
    case 'yandexMarket':
      return `https://market.yandex.ru/search?text=${encoded}`;
    default:
      return '';
  }
}

/**
 * Извлекает ключевые слова из названия товара.
 * Приоритет: бренд, модель, тип товара.
 * "Защитное стекло на Айфон 17 Про Макс, REMAX, GL27, Премиальное"
 *   → ["REMAX", "GL27", "стекло"]
 * "Одеяло утяжеленное/тяжелое, 172х205см 2 спальное двухспальное Обними, цвет белый 8кг"
 *   → ["Одеяло", "утяжеленное", "2 спальное"]
 */
function extractKeywords(name) {
  if (!name) return [];

  // Убираем лишнее
  let clean = name
    .replace(/[–—/\\,;:!?\(\)\[\]{}"]/g, ' ')  // знаки препинания → пробелы
    .replace(/\s+/g, ' ')
    .trim();

  const words = clean.split(' ').filter(w => w.length > 0);

  // Приоритетные слова (бренды, модели, размеры)
  const priority = [];
  const rest = [];

  const brandPatterns = [
    /^remax$/i, /^samsung$/i, /^apple$/i, /^xiaomi$/i, /^huawei$/i,
    /^honor$/i, /^realme$/i, /^oneplus$/i, /^sony$/i, /^lg$/i,
    /^nokia$/i, /^uniqcute$/i, /^canon$/i, /^nikon$/i
  ];

  const modelPatterns = [
    /^gl-?\d+/i, /^iphone/i, /^galaxy/i, /^redmi/i, /^mi\d+/i,
    /\d+[xх]\d+/i,  // размеры типа 172x205
    /^\d+кг$/i       // вес 8кг
  ];

  for (const word of words) {
    // Это бренд?
    const isBrand = brandPatterns.some(p => p.test(word));
    if (isBrand) { priority.push(word); continue; }

    // Это модель/размер?
    const isModel = modelPatterns.some(p => p.test(word));
    if (isModel) { priority.push(word); continue; }

    // Короткие слова (1-2 буквы) — пропускаем
    if (word.length <= 2) continue;

    // Стоп-слова
    const stopWords = ['на', 'для', 'из', 'с', 'в', 'и', 'не', 'от', 'по', 'за',
      'цвет', 'размер', 'тип', 'айфон', 'iphone', 'про', 'max', 'plus', 'mini',
      'премиальное', 'противоударное', 'усиленное', 'медицинского', 'эффектом',
      'объятий', 'двуспальное', 'двухспальное'];
    if (stopWords.includes(word.toLowerCase())) continue;

    rest.push(word);
  }

  // Собираем: приоритет + остальные (максимум 5 слов всего)
  const result = [...priority, ...rest].slice(0, 5);

  return result;
}
