/**
 * WP Content Migration - Admin Scripts
 */

(function ($) {
  "use strict";

  let importData = null;

  /**
   * Inicializace
   */
  $(document).ready(function () {
    $("#wpcm-parse-json").on("click", parseJson);
    $("#wpcm-start-import").on("click", startImport);
    $("#wpcm-refresh-history").on("click", loadHistory);

    // Auto-load history
    if ($("#wpcm-history-table").length > 0) {
      loadHistory();
    }
  });

  /**
   * Parse JSON a zobrazení náhledu
   */
  function parseJson() {
    const jsonInput = $("#wpcm-json-input").val().trim();

    if (!jsonInput) {
      alert("Prosím vložte JSON data");
      return;
    }

    try {
      importData = JSON.parse(jsonInput);

      if (!importData.pages || !Array.isArray(importData.pages)) {
        throw new Error('Neplatná struktura JSON - chybí pole "pages"');
      }

      renderPreview();
      $("#wpcm-preview").slideDown();
    } catch (e) {
      alert("Chyba při parsování JSON: " + e.message);
      importData = null;
    }
  }

  /**
   * Render náhledu
   */
  function renderPreview() {
    const $content = $("#wpcm-preview-content");
    $content.empty();

    if (!importData || !importData.pages) {
      return;
    }

    importData.pages.forEach(function (page) {
      const $pageItem = $('<div class="wpcm-page-item"></div>');

      $pageItem.append(
        '<h4 class="wpcm-page-title">' +
          escapeHtml(page.title || "Bez názvu") +
          "</h4>" +
          '<div class="wpcm-page-slug">/' +
          escapeHtml(page.slug) +
          "</div>",
      );

      if (page.blocks && page.blocks.length > 0) {
        const $blocksList = $('<div class="wpcm-blocks-list"></div>');

        page.blocks.forEach(function (block) {
          $blocksList.append(
            '<span class="wpcm-block-item">' +
              '<span class="wpcm-block-type">' +
              escapeHtml(block.originalType) +
              "</span>" +
              '<span class="wpcm-block-name">→ ' +
              escapeHtml(block.blockName) +
              "</span>" +
              "</span>",
          );
        });

        $pageItem.append($blocksList);
      }

      $content.append($pageItem);
    });

    // Summary
    const totalPages = importData.pages.length;
    const totalBlocks = importData.pages.reduce(function (sum, p) {
      return sum + (p.blocks ? p.blocks.length : 0);
    }, 0);

    $content.prepend(
      '<div class="wpcm-summary" style="margin-bottom: 16px; padding: 12px; background: #e7f3ff; border-radius: 4px;">' +
        "<strong>" +
        totalPages +
        " stránek</strong> obsahujících <strong>" +
        totalBlocks +
        " bloků</strong>" +
        "</div>",
    );
  }

  /**
   * Spuštění importu
   */
  function startImport() {
    if (!importData) {
      alert("Nejsou žádná data k importu");
      return;
    }

    const options = {
      createPages: $("#wpcm-create-pages").is(":checked"),
      downloadImages: $("#wpcm-download-images").is(":checked"),
      status: $('input[name="wpcm-status"]:checked').val(),
    };

    // UI update
    $("#wpcm-preview").slideUp();
    $("#wpcm-progress").slideDown();
    $("#wpcm-result").hide();

    updateProgress(0, "Připravuji import...");
    clearLog();

    // AJAX request
    $.ajax({
      url: wpcmData.ajaxUrl,
      type: "POST",
      data: {
        action: "wpcm_import_content",
        nonce: wpcmData.nonce,
        data: JSON.stringify(importData),
        options: JSON.stringify(options),
      },
      success: function (response) {
        if (response.success) {
          handleImportSuccess(response.data);
        } else {
          handleImportError(response.data);
        }
      },
      error: function (xhr, status, error) {
        handleImportError({ message: "AJAX error: " + error });
      },
    });
  }

  /**
   * Úspěšný import
   */
  function handleImportSuccess(data) {
    updateProgress(100, "Import dokončen!");

    const $result = $("#wpcm-result");
    const $content = $("#wpcm-result-content");
    $content.empty();

    // Vytvořené stránky
    if (data.created && data.created.length > 0) {
      const $success = $('<div class="wpcm-result-success"></div>');
      $success.append(
        "<h4>✅ Vytvořené stránky (" + data.created.length + ")</h4>",
      );

      data.created.forEach(function (page) {
        $success.append(
          '<div class="wpcm-created-page">' +
            '<span class="wpcm-created-page-title">' +
            escapeHtml(page.title) +
            "</span>" +
            '<span class="wpcm-created-page-actions">' +
            '<a href="' +
            escapeHtml(page.edit_url) +
            '" target="_blank" class="button button-small">Upravit</a>' +
            '<a href="' +
            escapeHtml(page.view_url) +
            '" target="_blank" class="button button-small">Zobrazit</a>' +
            "</span>" +
            "</div>",
        );

        addLog("✓ Vytvořeno: " + page.title, "success");
      });

      $content.append($success);
    }

    // Chyby
    if (data.errors && data.errors.length > 0) {
      const $errors = $('<div class="wpcm-result-errors"></div>');
      $errors.append("<h4>❌ Chyby (" + data.errors.length + ")</h4>");

      data.errors.forEach(function (err) {
        $errors.append(
          '<div class="wpcm-error-item">' +
            "<strong>" +
            escapeHtml(err.slug) +
            ":</strong> " +
            escapeHtml(err.message) +
            "</div>",
        );

        addLog("✗ Chyba: " + err.slug + " - " + err.message, "error");
      });

      $content.append($errors);
    }

    $result.slideDown();
  }

  /**
   * Chyba importu
   */
  function handleImportError(data) {
    updateProgress(0, "Import selhal");
    addLog("✗ " + (data.message || "Neznámá chyba"), "error");

    alert("Import selhal: " + (data.message || "Neznámá chyba"));
  }

  /**
   * Update progress bar
   */
  function updateProgress(percent, text) {
    $(".wpcm-progress-bar-inner").css("width", percent + "%");
    $("#wpcm-progress-text").text(text);
  }

  /**
   * Add log entry
   */
  function addLog(message, type) {
    type = type || "info";
    const $log = $("#wpcm-progress-log");
    $log.append(
      '<div class="log-entry ' + type + '">' + escapeHtml(message) + "</div>",
    );
    $log.scrollTop($log[0].scrollHeight);
  }

  /**
   * Clear log
   */
  function clearLog() {
    $("#wpcm-progress-log").empty();
  }

  /**
   * Escape HTML
   */
  function escapeHtml(text) {
    if (!text) return "";
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
  }

  /**
   * Load History
   */
  function loadHistory() {
    const $tbody = $("#wpcm-history-table tbody");
    $tbody.html('<tr><td colspan="6">Načítám...</td></tr>');

    $.ajax({
      url: wpcmData.ajaxUrl,
      type: "POST",
      data: {
        action: "wpcm_get_history",
        nonce: wpcmData.nonce,
      },
      success: function (res) {
        if (res.success) {
          renderHistory(res.data);
        } else {
          $tbody.html(
            '<tr><td colspan="6">Chyba: ' +
              escapeHtml(res.data.message) +
              "</td></tr>",
          );
        }
      },
      error: function () {
        $tbody.html('<tr><td colspan="6">Chyba spojení</td></tr>');
      },
    });
  }

  function renderHistory(history) {
    const $tbody = $("#wpcm-history-table tbody");
    $tbody.empty();

    if (!history || history.length === 0) {
      $tbody.html('<tr><td colspan="6">Žádná historie</td></tr>');
      return;
    }

    history.forEach(function (item) {
      const row = `<tr>
              <td>${escapeHtml(item.time)}</td>
              <td>${escapeHtml(item.title || "Unknown")}</td>
              <td>${item.final_post_id}</td>
              <td>${item.input_data_blocks}</td>
              <td>${Math.round(item.json_size / 1024)} KB</td>
              <td>${escapeHtml(item.strategy)}</td>
          </tr>`;
      $tbody.append(row);
    });
  }
})(jQuery);
