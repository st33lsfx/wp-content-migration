/**
 * WP Content Assistant - Editor Scripts
 * Allows inserting scraped content into ACF fields AND Gutenberg blocks
 * Supports Content Library with page selection
 */
(function ($) {
  "use strict";

  const data = window.wpcmEditorData || {};
  let $modal = null;
  let $currentInput = null;
  let selectedPageSlug = null;

  // Check if we have any data source
  const hasPostData = !!data.scrapedData;
  const hasLibrary = !!data.contentLibrary && data.contentLibrary.pages && data.contentLibrary.pages.length > 0;

  if (!hasPostData && !hasLibrary && !data.debug) {
    return;
  }

  $(document).ready(function () {
    initAssistant();
    initGutenbergAssistant();

    $(document).ajaxComplete(function () {
      initAssistant();
    });

    const observer = new MutationObserver(
      debounce(function () {
        initAssistant();
        initGutenbergAssistant();
      }, 500),
    );

    observer.observe(document.body, { childList: true, subtree: true });

    // DEBUG OVERLAY
    if (data.debug) {
      if ($("#wpcm-debug-overlay").length === 0) {
        $("body").append(
          '<div id="wpcm-debug-overlay" style="position:fixed;bottom:10px;right:10px;background:rgba(0,0,0,0.8);color:#0f0;padding:10px;z-index:9999999;font-family:monospace;font-size:12px;border-radius:4px;pointer-events:none;">WPCM: Initializing...</div>',
        );
      }
    }
  });

  function debounce(func, wait) {
    let timeout;
    return function () {
      const context = this,
        args = arguments;
      clearTimeout(timeout);
      timeout = setTimeout(() => func.apply(context, args), wait);
    };
  }

  function initAssistant() {
    const $inputs = $(
      'input[name^="acf["], textarea[name^="acf["], .acf-editor-wrap',
    ).not(".wpcm-has-assistant");

    if (data.debug) {
      const libraryPages = hasLibrary ? data.contentLibrary.pages.length : 0;
      if (!hasPostData && !hasLibrary) {
        let msg = "<b>NO DATA FOUND</b><br>";
        if (data.jsonError) {
          msg = `<b style="color:yellow">JSON ERROR:</b> ${data.jsonError}<br>`;
        }

        $("#wpcm-debug-overlay")
          .css({ background: "rgba(255,0,0,0.9)", color: "white" })
          .html(`WPCM: Loaded.<br>${msg}Post ID: ${data.postId || "?"}<br>Check if import ran for this page!`);
      } else {
        const total = $(".wpcm-has-assistant").length;
        const found = $inputs.length;
        const gutenbergBlocks = $(".wpcm-gutenberg-wand").length;
        $("#wpcm-debug-overlay")
          .css({ background: "rgba(0,0,0,0.8)", color: "#0f0" })
          .html(
            `WPCM: Running...<br>ACF inputs: ${found}<br>Gutenberg: ${gutenbergBlocks}<br>` +
            `Post Data: ${hasPostData ? "YES" : "NO"}<br>` +
            `Library Pages: ${libraryPages}`
          );
      }
    }

    if (!hasPostData && !hasLibrary) return;

    $inputs.each(function () {
      const $input = $(this);
      addMagicWand($input);
    });
  }

  // Gutenberg Block Editor Support
  function initGutenbergAssistant() {
    if (!hasPostData && !hasLibrary) return;

    // Add floating button to Gutenberg editor toolbar
    addGutenbergToolbarButton();

    // Add wand to individual blocks when selected
    addWandToSelectedBlock();
  }

  function addGutenbergToolbarButton() {
    // Check if we already added the button
    if ($('.wpcm-gutenberg-toolbar-btn').length > 0) return;

    // Find Gutenberg top toolbar
    const $toolbar = $('.edit-post-header-toolbar, .editor-header__toolbar');
    if ($toolbar.length === 0) return;

    const $btn = $(`
      <button type="button" class="components-button wpcm-gutenberg-toolbar-btn"
              style="margin-left: 8px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; border-radius: 4px; padding: 6px 12px; font-size: 13px; display: flex; align-items: center; gap: 6px;"
              title="Content Library - Vložit obsah ze scrapu">
        <span style="font-size: 16px;">✨</span>
        <span>Content Library</span>
      </button>
    `);

    $btn.on('click', function(e) {
      e.preventDefault();
      openGutenbergModal();
    });

    $toolbar.append($btn);
  }

  function addWandToSelectedBlock() {
    // Find the currently selected block's toolbar
    const $blockToolbar = $('.block-editor-block-toolbar');
    if ($blockToolbar.length === 0) return;
    if ($blockToolbar.find('.wpcm-block-wand').length > 0) return;

    const $wand = $(`
      <button type="button" class="components-button wpcm-block-wand"
              style="padding: 8px; font-size: 16px;" title="Vložit obsah ze scrapu">
        ✨
      </button>
    `);

    $wand.on('click', function(e) {
      e.preventDefault();
      e.stopPropagation();
      openGutenbergModal();
    });

    $blockToolbar.find('.block-editor-block-toolbar__slot').append($wand);
  }

  function openGutenbergModal() {
    $currentInput = { type: 'gutenberg' };

    if (!$modal) {
      createModal();
    }
    renderModalContent();
    $modal.fadeIn(200);
  }

  function insertIntoGutenberg(text) {
    // Use WordPress Block Editor API to insert content
    if (window.wp && window.wp.data && window.wp.data.dispatch) {
      const { insertBlocks, replaceBlocks } = window.wp.data.dispatch('core/block-editor');
      const { getSelectedBlock } = window.wp.data.select('core/block-editor');
      const { createBlock } = window.wp.blocks;

      const selectedBlock = getSelectedBlock();

      // Check if text looks like HTML
      const isHtml = text.includes('<') && text.includes('>');

      if (selectedBlock) {
        // If a block is selected, try to update it
        if (selectedBlock.name === 'core/paragraph' || selectedBlock.name === 'core/heading') {
          // Replace content of the selected block
          const updatedBlock = createBlock(selectedBlock.name, {
            ...selectedBlock.attributes,
            content: text
          });
          replaceBlocks(selectedBlock.clientId, updatedBlock);
        } else {
          // Insert a new paragraph block after the selected one
          const newBlock = isHtml
            ? createBlock('core/html', { content: text })
            : createBlock('core/paragraph', { content: text });
          insertBlocks(newBlock);
        }
      } else {
        // No block selected, insert new paragraph
        const newBlock = isHtml
          ? createBlock('core/html', { content: text })
          : createBlock('core/paragraph', { content: text });
        insertBlocks(newBlock);
      }

      return true;
    }
    return false;
  }

  function addMagicWand($el) {
    $el.addClass("wpcm-has-assistant");

    const $wrapper = $('<div class="wpcm-wand-wrapper"></div>');
    const $icon = $(
      '<div class="wpcm-wand-icon" title="Vložit obsah ze scrapu">✨</div>',
    );

    if ($el.hasClass("acf-editor-wrap")) {
      $el.find(".wp-editor-tools").append($icon);
      $icon.addClass("wpcm-wand-wysiwyg");
    } else {
      $el.wrap($wrapper);
      $el.parent().append($icon);
    }

    $icon.on("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      openModal($el);
    });
  }

  function openModal($targetInput) {
    if ($targetInput.hasClass("acf-editor-wrap")) {
      const editorId = $targetInput.find("textarea").attr("id");
      $currentInput = { type: "wysiwyg", id: editorId };
    } else {
      $currentInput = { type: "input", el: $targetInput };
    }

    if (!$modal) {
      createModal();
    }
    renderModalContent();
    $modal.fadeIn(200);
  }

  function createModal() {
    $modal = $(
      '<div class="wpcm-modal-overlay">' +
        '<div class="wpcm-modal wpcm-modal-large">' +
        '<div class="wpcm-modal-header">' +
        "<h3>Vložit obsah ze scrapu</h3>" +
        '<button class="wpcm-modal-close">&times;</button>' +
        "</div>" +
        '<div class="wpcm-modal-controls"></div>' +
        '<div class="wpcm-modal-body"></div>' +
        "</div>" +
        "</div>",
    );

    $("body").append($modal);

    $modal
      .find(".wpcm-modal-close, .wpcm-modal-overlay")
      .on("click", function (e) {
        if (e.target === this) {
          $modal.fadeOut(200);
          $currentInput = null;
        }
      });
  }

  function renderModalContent() {
    const $controls = $modal.find(".wpcm-modal-controls");
    const $body = $modal.find(".wpcm-modal-body");
    $controls.empty();
    $body.empty();

    // Build page options
    const pages = [];

    // Add current post data if available
    if (hasPostData && data.scrapedData) {
      pages.push({
        slug: '__current__',
        title: 'Aktuální stránka (post meta)',
        data: data.scrapedData
      });
    }

    // Add library pages
    if (hasLibrary) {
      data.contentLibrary.pages.forEach(page => {
        pages.push({
          slug: page.slug,
          title: page.title || page.slug,
          url: page.url || '',
          data: page
        });
      });
    }

    // If we have multiple pages, show selector
    if (pages.length > 1) {
      const $pageSelector = $(`
        <div class="wpcm-page-selector">
          <label>Vyberte stránku:</label>
          <select id="wpcm-page-select">
            ${pages.map(p => `<option value="${escapeHtml(p.slug)}">${escapeHtml(p.title)}</option>`).join('')}
          </select>
          <span class="wpcm-page-count">${pages.length} stránek v knihovně</span>
        </div>
      `);
      $controls.append($pageSelector);

      // Set default selection
      selectedPageSlug = pages[0].slug;

      // Handle page change
      $controls.find('#wpcm-page-select').on('change', function() {
        selectedPageSlug = $(this).val();
        renderPageContent(pages, $body);
      });
    } else if (pages.length === 1) {
      selectedPageSlug = pages[0].slug;
    }

    // Render content for selected page
    renderPageContent(pages, $body);
  }

  function renderPageContent(pages, $body) {
    $body.empty();

    const selectedPage = pages.find(p => p.slug === selectedPageSlug);
    if (!selectedPage) {
      $body.html('<p class="wpcm-no-data">Vyberte stránku ze seznamu</p>');
      return;
    }

    const pageData = selectedPage.data;

    // Show page info
    if (selectedPage.url) {
      $body.append(`<div class="wpcm-page-info">
        <strong>URL:</strong> <a href="${escapeHtml(selectedPage.url)}" target="_blank">${escapeHtml(selectedPage.url)}</a>
      </div>`);
    }

    // Get sections/blocks from page data
    const sections = pageData.blocks || [];

    if (sections.length === 0) {
      $body.append('<p class="wpcm-no-data">Tato stránka nemá žádné sekce.</p>');
      return;
    }

    // Render sections
    sections.forEach((section, index) => {
      const $section = $('<div class="wpcm-modal-section"></div>');
      const blockName = section.blockName || section.originalType || `Sekce ${index + 1}`;
      $section.append(`<h4>${escapeHtml(blockName)}</h4>`);

      const $values = $('<div class="wpcm-values-list"></div>');
      const flatValues = flattenObject(section.acfData || {});

      for (const [key, val] of Object.entries(flatValues)) {
        if (typeof val === "string" && val.trim().length > 0 && !val.startsWith("http")) {
          const $row = $('<div class="wpcm-value-row"></div>');
          const $preview = $(`<div class="wpcm-value-preview" title="${escapeHtml(val)}">
            <strong>${key}:</strong> ${escapeHtml(truncate(val, 60))}
          </div>`);
          const $btn = $('<button class="button button-small">Vložit</button>');
          $btn.on("click", () => insertValue(val));
          $row.append($preview).append($btn);
          $values.append($row);
        }
        // IMAGE DETECTION
        else if (
          typeof val === "string" &&
          (val.match(/\.(jpeg|jpg|gif|png|webp|svg)$/i) ||
            val.includes("imagedelivery.net") ||
            val.startsWith("http"))
        ) {
          const $row = $('<div class="wpcm-value-row"></div>');
          const isImage = val.match(/\.(jpeg|jpg|gif|png|webp|svg)$/i);

          let previewHtml = "";
          if (isImage) {
            previewHtml = `<img src="${escapeHtml(val)}" style="max-width:50px;max-height:50px;vertical-align:middle;margin-right:10px;">`;
          }

          const $preview = $(`<div class="wpcm-value-preview" title="${escapeHtml(val)}">
            ${previewHtml}<strong>${key}:</strong> ${escapeHtml(truncate(val, 40))}
          </div>`);

          const $btn = $('<button class="button button-small wpcm-insert-image">Vložit Obrázek</button>');
          $btn.on("click", function () {
            const $thisBtn = $(this);
            $thisBtn.text("⏳").prop("disabled", true);

            $.ajax({
              url: window.ajaxurl || "/wp-admin/admin-ajax.php",
              type: "POST",
              data: {
                action: "wpcm_sideload_image",
                nonce: data.nonce || "",
                url: val,
              },
              success: function (res) {
                if (res.success) {
                  insertImage(res.data);
                  $thisBtn.text("✅");
                } else {
                  $thisBtn.text("❌");
                  alert("Chyba: " + (res.data.message || "Unknown"));
                }
              },
              error: function () {
                $thisBtn.text("❌");
              },
            });
          });

          $row.append($preview).append($btn);
          $values.append($row);
        }
      }

      $section.append($values);
      $body.append($section);
    });

    // Also show articleContent if available
    if (pageData.articleContent) {
      const $article = $('<div class="wpcm-modal-section wpcm-article-section"></div>');
      $article.append('<h4>📝 Obsah článku</h4>');

      const $values = $('<div class="wpcm-values-list"></div>');

      if (pageData.articleContent.text) {
        const textPreview = truncate(pageData.articleContent.text, 200);
        const $row = $('<div class="wpcm-value-row"></div>');
        $row.append(`<div class="wpcm-value-preview"><strong>Text:</strong> ${escapeHtml(textPreview)}</div>`);
        const $btn = $('<button class="button button-small">Vložit text</button>');
        $btn.on("click", () => insertValue(pageData.articleContent.text));
        $row.append($btn);
        $values.append($row);
      }

      if (pageData.articleContent.html) {
        const $row = $('<div class="wpcm-value-row"></div>');
        $row.append(`<div class="wpcm-value-preview"><strong>HTML:</strong> (${pageData.articleContent.html.length} znaků)</div>`);
        const $btn = $('<button class="button button-small">Vložit HTML</button>');
        $btn.on("click", () => insertValue(pageData.articleContent.html));
        $row.append($btn);
        $values.append($row);
      }

      if (pageData.articleContent.images && pageData.articleContent.images.length > 0) {
        pageData.articleContent.images.forEach((img, idx) => {
          const $row = $('<div class="wpcm-value-row"></div>');
          $row.append(`<div class="wpcm-value-preview">
            <img src="${escapeHtml(img.src)}" style="max-width:50px;max-height:50px;vertical-align:middle;margin-right:10px;">
            <strong>Obrázek ${idx + 1}:</strong> ${escapeHtml(truncate(img.src, 40))}
          </div>`);
          const $btn = $('<button class="button button-small wpcm-insert-image">Vložit</button>');
          $btn.on("click", function () {
            const $thisBtn = $(this);
            $thisBtn.text("⏳").prop("disabled", true);
            $.ajax({
              url: window.ajaxurl || "/wp-admin/admin-ajax.php",
              type: "POST",
              data: {
                action: "wpcm_sideload_image",
                nonce: data.nonce || "",
                url: img.src,
              },
              success: function (res) {
                if (res.success) {
                  insertImage(res.data);
                  $thisBtn.text("✅");
                } else {
                  $thisBtn.text("❌");
                }
              },
              error: function () {
                $thisBtn.text("❌");
              },
            });
          });
          $row.append($btn);
          $values.append($row);
        });
      }

      $article.append($values);
      $body.append($article);
    }

    // Meta Description
    if (pageData.metaDescription) {
      const $meta = $('<div class="wpcm-modal-section"><h4>Meta Description</h4></div>');
      const $row = $('<div class="wpcm-value-row"></div>');
      $row.append(`<div class="wpcm-value-preview">${escapeHtml(pageData.metaDescription)}</div>`);
      const $btn = $('<button class="button button-small">Vložit</button>');
      $btn.on("click", () => insertValue(pageData.metaDescription));
      $row.append($btn);
      $meta.append($row);
      $body.prepend($meta);
    }
  }

  function insertValue(text) {
    if (!$currentInput) return;

    if ($currentInput.type === "gutenberg") {
      // Insert into Gutenberg block editor
      if (insertIntoGutenberg(text)) {
        $modal.fadeOut(200);
        showGutenbergFeedback();
      }
    } else if ($currentInput.type === "wysiwyg") {
      if (window.tinyMCE && window.tinyMCE.get($currentInput.id)) {
        window.tinyMCE.get($currentInput.id).insertContent(text);
      } else {
        $("#" + $currentInput.id).val($("#" + $currentInput.id).val() + text);
      }
      $modal.fadeOut(200);
      showFeedback();
    } else {
      const existing = $currentInput.el.val();
      $currentInput.el.val(existing ? existing + " " + text : text);
      $currentInput.el.trigger("change");
      $modal.fadeOut(200);
      showFeedback();
    }
  }

  function showGutenbergFeedback() {
    const $btn = $('.wpcm-gutenberg-toolbar-btn');
    if ($btn.length) {
      $btn.css('background', 'linear-gradient(135deg, #10b981 0%, #059669 100%)');
      $btn.find('span:first').text('✅');
      setTimeout(() => {
        $btn.css('background', 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)');
        $btn.find('span:first').text('✨');
      }, 1500);
    }
  }

  function insertImage(imgData) {
    if (!$currentInput) return;

    if ($currentInput.type === "gutenberg") {
      // Insert image block into Gutenberg
      if (window.wp && window.wp.data && window.wp.blocks) {
        const { insertBlocks } = window.wp.data.dispatch('core/block-editor');
        const { createBlock } = window.wp.blocks;

        const imageBlock = createBlock('core/image', {
          id: imgData.id,
          url: imgData.url,
          alt: imgData.alt || '',
        });
        insertBlocks(imageBlock);

        $modal.fadeOut(200);
        showGutenbergFeedback();
      }
      return;
    }

    const isImageField =
      $currentInput.type === "input" &&
      ($currentInput.el.attr("type") === "hidden" ||
        $currentInput.el.closest(".acf-field-image").length > 0);

    if (isImageField) {
      $currentInput.el.val(imgData.id).trigger("change");
    } else if ($currentInput.type === "wysiwyg") {
      const html = `<img src="${imgData.url}" class="wp-image-${imgData.id}" />`;
      if (window.tinyMCE && window.tinyMCE.get($currentInput.id)) {
        window.tinyMCE.get($currentInput.id).insertContent(html);
      } else {
        $("#" + $currentInput.id).val($("#" + $currentInput.id).val() + html);
      }
    } else {
      $currentInput.el.val(imgData.url).trigger("change");
    }

    $modal.fadeOut(200);
    showFeedback();
  }

  function showFeedback() {
    const $wand =
      $currentInput.type === "input"
        ? $currentInput.el.parent().find(".wpcm-wand-icon")
        : $currentInput.el.find(".wpcm-wand-icon");

    $wand.text("✅");
    setTimeout(() => $wand.text("✨"), 1500);
  }

  function flattenObject(obj, prefix = "") {
    let result = {};
    for (const key in obj) {
      if (typeof obj[key] === "object" && obj[key] !== null) {
        const nested = flattenObject(obj[key], prefix + key + ".");
        result = { ...result, ...nested };
      } else {
        result[prefix + key] = obj[key];
      }
    }
    return result;
  }

  function escapeHtml(text) {
    if (!text) return "";
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
  }

  function truncate(str, n) {
    return str.length > n ? str.substr(0, n - 1) + "..." : str;
  }
})(jQuery);
