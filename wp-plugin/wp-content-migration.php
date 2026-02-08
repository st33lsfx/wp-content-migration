<?php

/**
 * Plugin Name: WP Content Migration
 * Plugin URI: https://github.com/your-repo/wp-content-migration
 * Description: Import obsahu ze scraperu do ACF bloků
 * Version: 1.0.7
 * Author: Your Company
 * Author URI: https://yourcompany.cz
 * License: GPL-2.0+
 * Text Domain: wp-content-migration
 */

// Zabráníme přímému přístupu
if (!defined('ABSPATH')) {
    exit;
}

// Konstanty
define('WPCM_VERSION', '1.0.7');
define('WPCM_PLUGIN_DIR', plugin_dir_path(__FILE__));
define('WPCM_PLUGIN_URL', plugin_dir_url(__FILE__));

/**
 * Hlavní třída pluginu
 */
class WP_Content_Migration
{

    /**
     * Instance pluginu
     */
    private static $instance = null;

    /**
     * Vercel API URL (nastavitelná v admin panelu)
     */
    private $api_url = '';

    /**
     * Získání instance
     */
    public static function get_instance()
    {
        if (null === self::$instance) {
            self::$instance = new self();
        }
        return self::$instance;
    }

    /**
     * Konstruktor
     */
    private function __construct()
    {
        $this->api_url = get_option('wpcm_api_url', 'https://your-app.vercel.app');

        // Admin menu
        add_action('admin_menu', [$this, 'add_admin_menu']);

        // Registrace nastavení
        add_action('admin_init', [$this, 'register_settings']);

        // AJAX handlery
        add_action('wp_ajax_wpcm_import_content', [$this, 'ajax_import_content']);
        add_action('wp_ajax_wpcm_sideload_image', [$this, 'ajax_sideload_image']);
        add_action('wp_ajax_wpcm_get_history', [$this, 'ajax_get_history']);

        // REST API
        add_action('rest_api_init', [$this, 'register_rest_routes']);

        // Enqueue admin skripty
        add_action('admin_enqueue_scripts', [$this, 'enqueue_admin_scripts']);
        // Nově i pro Gutenberg specificky
        add_action('enqueue_block_editor_assets', [$this, 'enqueue_admin_scripts']);

        // DEBUG NOTICE
        add_action('admin_notices', [$this, 'debug_admin_notice']);
    }

    /**
     * Registrace REST API routes
     */
    public function register_rest_routes()
    {
        register_rest_route('wpcm/v1', '/import', [
            'methods' => 'POST',
            'callback' => [$this, 'rest_import_content'],
            'permission_callback' => function () {
                return current_user_can('edit_posts');
            }
        ]);

        register_rest_route('wpcm/v1', '/settings', [
            'methods' => 'POST',
            'callback' => [$this, 'rest_update_settings'],
            'permission_callback' => function () {
                return current_user_can('manage_options');
            }
        ]);

        // ACF Fields endpoint
        register_rest_route('wpcm/v1', '/acf-fields', [
            'methods' => 'GET',
            'callback' => [$this, 'rest_get_acf_fields'],
            'permission_callback' => function () {
                return current_user_can('edit_posts');
            }
        ]);

        // Content Library – GET (seznam)
        register_rest_route('wpcm/v1', '/content-library', [
            'methods' => 'GET',
            'callback' => [$this, 'rest_get_content_library'],
            'permission_callback' => function () {
                return current_user_can('edit_posts');
            },
        ]);

        // Content Library – POST (uložení) na samostatné cestě kvůli 405 na některých hostinzích
        register_rest_route('wpcm/v1', '/content-library/save', [
            'methods' => 'POST',
            'callback' => [$this, 'rest_save_content_library'],
            'permission_callback' => function () {
                return current_user_can('edit_posts');
            },
        ]);

        register_rest_route('wpcm/v1', '/content-library/page/(?P<slug>[a-zA-Z0-9-_]+)', [
            'methods' => 'GET',
            'callback' => [$this, 'rest_get_library_page'],
            'permission_callback' => function () {
                return current_user_can('edit_posts');
            }
        ]);
    }

    /**
     * REST API Handler - Get Content Library (all scraped pages)
     */
    public function rest_get_content_library()
    {
        $library = get_option('wpcm_content_library', []);

        if (empty($library)) {
            return rest_ensure_response([
                'pages' => [],
                'sourceUrl' => '',
                'scrapedAt' => null
            ]);
        }

        // Return summary of pages (without full content for performance)
        $summary = [
            'sourceUrl' => isset($library['sourceUrl']) ? $library['sourceUrl'] : '',
            'scrapedAt' => isset($library['scrapedAt']) ? $library['scrapedAt'] : null,
            'pages' => []
        ];

        if (isset($library['pages']) && is_array($library['pages'])) {
            foreach ($library['pages'] as $page) {
                $summary['pages'][] = [
                    'slug' => $page['slug'],
                    'title' => $page['title'],
                    'url' => isset($page['url']) ? $page['url'] : '',
                    'sectionsCount' => isset($page['blocks']) ? count($page['blocks']) : 0,
                    'pageType' => isset($page['pageType']) ? $page['pageType'] : 'unknown'
                ];
            }
        }

        return rest_ensure_response($summary);
    }

    /**
     * REST API Handler - Save Content Library (full site scrape)
     */
    public function rest_save_content_library($request)
    {
        $params = $request->get_json_params();

        if (!isset($params['pages']) || !is_array($params['pages'])) {
            return new WP_Error('invalid_data', 'Invalid library data', ['status' => 400]);
        }

        $library = [
            'sourceUrl' => isset($params['sourceUrl']) ? sanitize_url($params['sourceUrl']) : '',
            'scrapedAt' => current_time('mysql'),
            'pages' => $params['pages']
        ];

        // Encode as base64 to handle special characters
        $json_data = wp_json_encode($library);
        if (!$json_data) {
            $json_data = json_encode($library, JSON_INVALID_UTF8_IGNORE);
        }
        $encoded_data = 'BASE64:' . base64_encode($json_data);

        update_option('wpcm_content_library', $encoded_data, false);

        return rest_ensure_response([
            'success' => true,
            'pagesCount' => count($params['pages']),
            'message' => 'Content library saved successfully'
        ]);
    }

    /**
     * REST API Handler - Get single page from Content Library
     */
    public function rest_get_library_page($request)
    {
        $slug = $request->get_param('slug');
        $library_raw = get_option('wpcm_content_library', '');

        if (empty($library_raw)) {
            return new WP_Error('not_found', 'Content library is empty', ['status' => 404]);
        }

        // Decode library
        $library = null;
        if (is_string($library_raw) && strpos($library_raw, 'BASE64:') === 0) {
            $b64 = substr($library_raw, 7);
            $json = base64_decode($b64);
            $library = json_decode($json, true);
        } elseif (is_array($library_raw)) {
            $library = $library_raw;
        }

        if (!$library || !isset($library['pages'])) {
            return new WP_Error('invalid_data', 'Invalid library data', ['status' => 500]);
        }

        // Find page by slug
        foreach ($library['pages'] as $page) {
            if ($page['slug'] === $slug) {
                return rest_ensure_response($page);
            }
        }

        return new WP_Error('not_found', 'Page not found in library', ['status' => 404]);
    }

    /**
     * REST API Handler pro získání ACF polí
     */
    public function rest_get_acf_fields()
    {
        if (!function_exists('acf_get_field_groups')) {
            return rest_ensure_response([]);
        }

        $field_groups = acf_get_field_groups();
        $result = [];

        foreach ($field_groups as $group) {
            $fields = acf_get_fields($group['key']);
            $fields_data = [];

            if ($fields) {
                foreach ($fields as $field) {
                    $fields_data[] = [
                        'key' => $field['key'],
                        'name' => $field['name'],
                        'label' => $field['label'],
                        'type' => $field['type'],
                    ];
                }
            }

            $result[] = [
                'key' => $group['key'],
                'title' => $group['title'],
                'fields' => $fields_data,
            ];
        }

        return rest_ensure_response($result);
    }

    /**
     * REST API Handler pro import
     */
    public function rest_import_content($request)
    {
        $params = $request->get_json_params();
        $pages = isset($params['pages']) ? $params['pages'] : null;
        $options = isset($params['options']) ? $params['options'] : [];

        if (!$pages || !is_array($pages)) {
            return new WP_Error('invalid_data', 'Invalid pages data', ['status' => 400]);
        }

        $results = [
            'created' => [],
            'errors' => [],
        ];

        foreach ($pages as $page_data) {
            try {
                $page_id = $this->import_page($page_data, $options);
                $results['created'][] = [
                    'id' => $page_id,
                    'title' => $page_data['title'],
                    'edit_url' => get_edit_post_link($page_id, 'raw'),
                    'view_url' => get_permalink($page_id),
                ];
            } catch (Exception $e) {
                $results['errors'][] = [
                    'slug' => $page_data['slug'],
                    'message' => $e->getMessage(),
                ];
            }
        }

        return rest_ensure_response($results);
    }

    /**
     * Import jedné stránky
     */
    private function import_page($page_data, $options)
    {
        $post_status = isset($options['status']) ? $options['status'] : 'draft';
        $create_page = isset($options['createPages']) ? $options['createPages'] : true;
        // Pokud je ID stránky v datech (z výběru v aplikaci), použijeme ho
        $target_page_id = isset($page_data['targetPageId']) ? intval($page_data['targetPageId']) : 0;
        $import_strategy = isset($options['importStrategy']) ? $options['importStrategy'] : 'blocks';
        $download_images = isset($options['downloadImages']) ? $options['downloadImages'] : true;

        // Post Type Support
        $post_type = isset($options['postType']) ? $options['postType'] : 'page';

        // Detect page type (article vs landing)
        $page_type = isset($page_data['pageType']) ? $page_data['pageType'] : 'unknown';
        $has_article_content = isset($page_data['articleContent']) && !empty($page_data['articleContent']['html']);

        $post_data = [
            'post_title'   => $page_data['title'],
            'post_status'  => $post_status,
            'post_type'    => $post_type,
        ];

        if (!$target_page_id && !empty($page_data['slug'])) {
            $post_data['post_name'] = $page_data['slug'];
        }

        // Determine content based on page type and strategy
        if ($has_article_content && ($import_strategy === 'html' || $import_strategy === 'article' || $page_type === 'article')) {
            // Use article content for blog posts
            $post_data['post_content'] = $this->process_article_content($page_data['articleContent'], $download_images);
        } elseif ($import_strategy === 'blocks' && isset($page_data['blocks'])) {
            $post_data['post_content'] = $this->build_gutenberg_content($page_data['blocks'], $download_images);
        } elseif ($import_strategy === 'html' && isset($page_data['blocks'])) {
            $post_data['post_content'] = $this->build_html_content($page_data['blocks'], $download_images);
        }

        // Najít existující stránku
        // IMPORTANT: Check for page_by_path with post_type!
        $existing = null;
        if ($target_page_id) {
            $existing = get_post($target_page_id);
        } else {
            $existing = get_page_by_path($page_data['slug'], OBJECT, $post_type);
        }

        $post_id = 0;

        if ($existing) {
            $post_id = $existing->ID; // Vždy nastavíme ID

            // Pokud je strategie 'assistant', neaktualizujeme post
            if ($import_strategy !== 'assistant') {
                $post_data['ID'] = $existing->ID;

                if ($import_strategy === 'meta') {
                    unset($post_data['post_content']);
                }

                $post_id = wp_update_post($post_data, true);
            }
        } else {
            // Vytvoření nové
            if (!$create_page && !$target_page_id) {
                return 0; // Skip
            }
            $post_id = wp_insert_post($post_data, true);
        }

        if (is_wp_error($post_id)) {
            throw new Exception($post_id->get_error_message());
        }

        // Featured Image (og:image)
        if ($post_id && !empty($page_data['ogImage']) && $download_images) {
            if (!has_post_thumbnail($post_id)) {
                $thumb_id = $this->download_image($page_data['ogImage']);
                if ($thumb_id && !is_wp_error($thumb_id)) {
                    set_post_thumbnail($post_id, $thumb_id);
                }
            }
        }

        // Import do ACF Meta
        if (($import_strategy === 'meta' || $import_strategy === 'hybrid') && isset($page_data['blocks'])) {
            $this->import_acf_meta($post_id, $page_data['blocks'], $download_images);
        }

        if ($import_strategy !== 'assistant' && !empty($page_data['metaDescription'])) {
            update_post_meta($post_id, '_yoast_wpseo_metadesc', $page_data['metaDescription']);
            update_post_meta($post_id, '_aioseo_description', $page_data['metaDescription']);
        }

        // Import categories and tags for articles
        if ($has_article_content && $post_type === 'post') {
            // Import categories
            if (!empty($page_data['articleContent']['categories'])) {
                $category_ids = [];
                foreach ($page_data['articleContent']['categories'] as $cat_name) {
                    $cat_name = sanitize_text_field($cat_name);
                    $term = term_exists($cat_name, 'category');
                    if (!$term) {
                        $term = wp_insert_term($cat_name, 'category');
                    }
                    if (!is_wp_error($term)) {
                        $category_ids[] = is_array($term) ? $term['term_id'] : $term;
                    }
                }
                if (!empty($category_ids)) {
                    wp_set_post_categories($post_id, $category_ids);
                }
            }

            // Import tags
            if (!empty($page_data['articleContent']['tags'])) {
                $tags = array_map('sanitize_text_field', $page_data['articleContent']['tags']);
                wp_set_post_tags($post_id, $tags, false);
            }

            // Set author if available
            if (!empty($page_data['articleContent']['author'])) {
                update_post_meta($post_id, '_wpcm_original_author', sanitize_text_field($page_data['articleContent']['author']));
            }

            // Set publish date if available
            if (!empty($page_data['articleContent']['publishDate'])) {
                update_post_meta($post_id, '_wpcm_original_publish_date', sanitize_text_field($page_data['articleContent']['publishDate']));
            }
        }

        // --- SAFE ENCODE (BASE64) ---
        $json_data = wp_json_encode($page_data);
        if (!$json_data) {
            $json_data = json_encode($page_data, JSON_INVALID_UTF8_IGNORE);
        }

        $encoded_data = 'BASE64:' . base64_encode($json_data);

        // Uložíme 
        $res = update_post_meta($post_id, '_wpcm_scraped_data', $encoded_data);

        // --- LOGOVÁNÍ PRO DIAGNOSTIKU ---
        // --- LOGOVÁNÍ PRO DIAGNOSTIKU & HISTORY ---
        $log_entry = [
            'time' => current_time('mysql'),
            'target_id' => $target_page_id,
            'final_post_id' => $post_id,
            'title' => $page_data['title'],
            'input_data_blocks' => isset($page_data['blocks']) && is_array($page_data['blocks']) ? count($page_data['blocks']) : 0,
            'json_size' => strlen($json_data),
            'meta_update_result' => $res === false ? 'FALSE' : 'TRUE',
            'strategy' => $import_strategy,
            'page_type' => $page_type,
            'has_article_content' => $has_article_content ? 'YES' : 'NO',
            'article_images' => $has_article_content && isset($page_data['articleContent']['images']) ? count($page_data['articleContent']['images']) : 0
        ];

        // 1. Single Last Log (for existing debug notice)
        update_option('wpcm_last_debug_log', $log_entry);

        // 2. History Array (Last 50)
        $history = get_option('wpcm_import_history', []);
        if (!is_array($history)) $history = [];
        $history[] = $log_entry;
        if (count($history) > 50) {
            $history = array_slice($history, -50);
        }
        update_option('wpcm_import_history', $history);

        // -------------------------------- The end

        return $post_id;
    }

    /**
     * Import dat do ACF Meta polí (post_meta)
     */
    private function import_acf_meta($post_id, $blocks, $download_images)
    {
        foreach ($blocks as $block) {
            $acf_data = $block['acfData'];

            if ($download_images) {
                $acf_data = $this->process_images($acf_data);
            }

            foreach ($acf_data as $key => $value) {
                if (function_exists('update_field')) {
                    update_field($key, $value, $post_id);
                } else {
                    update_post_meta($post_id, $key, $value);
                }
            }
        }
    }

    /**
     * Registrace admin menu
     */
    public function add_admin_menu()
    {
        add_menu_page(
            __('Content Migration', 'wp-content-migration'),
            __('Content Migration', 'wp-content-migration'),
            'manage_options',
            'wp-content-migration',
            [$this, 'render_admin_page'],
            'dashicons-download',
            100
        );

        add_submenu_page(
            'wp-content-migration',
            __('Nastavení', 'wp-content-migration'),
            __('Nastavení', 'wp-content-migration'),
            'manage_options',
            'wp-content-migration-settings',
            [$this, 'render_settings_page']
        );
    }

    /**
     * Registrace nastavení
     */
    public function register_settings()
    {
        register_setting('wpcm_settings', 'wpcm_api_url');
        register_setting('wpcm_settings', 'wpcm_api_key');
    }

    /**
     * Enqueue admin skripty
     */
    public function enqueue_admin_scripts($hook)
    {
        // 1. Settings page scripts
        if (strpos($hook, 'wp-content-migration') !== false) {
            wp_enqueue_style(
                'wpcm-admin-styles',
                WPCM_PLUGIN_URL . 'assets/admin.css',
                [],
                WPCM_VERSION
            );

            wp_enqueue_script(
                'wpcm-admin-scripts',
                WPCM_PLUGIN_URL . 'assets/admin.js',
                ['jquery'],
                WPCM_VERSION,
                true
            );

            wp_localize_script('wpcm-admin-scripts', 'wpcmData', [
                'ajaxUrl' => admin_url('admin-ajax.php'),
                'nonce' => wp_create_nonce('wpcm_nonce'),
                'apiUrl' => $this->api_url,
            ]);
        }

        // 2. Editor scripts

        $post_id = isset($_GET['post']) ? intval($_GET['post']) : 0;

        // Try to get post-specific scraped data first
        $scraped_data = $post_id ? get_post_meta($post_id, '_wpcm_scraped_data', true) : null;
        $decoded_data = null;

        if ($scraped_data) {
            // Check for Base64 prefix
            if (strpos($scraped_data, 'BASE64:') === 0) {
                $b64 = substr($scraped_data, 7);
                $json = base64_decode($b64);
                $decoded_data = json_decode($json);
            } else {
                // Fallback for old data
                $decoded_data = json_decode($scraped_data);
                if (!$decoded_data) {
                    $decoded_data = json_decode(stripslashes($scraped_data));
                }
            }
        }

        // Load Content Library for page picker
        $content_library = null;
        $library_raw = get_option('wpcm_content_library', '');

        if (!empty($library_raw)) {
            if (is_string($library_raw) && strpos($library_raw, 'BASE64:') === 0) {
                $b64 = substr($library_raw, 7);
                $json = base64_decode($b64);
                $content_library = json_decode($json);
            } elseif (is_array($library_raw)) {
                $content_library = $library_raw;
            }
        }

        $json_error_msg = json_last_error_msg();
        if ($decoded_data || $content_library) $json_error_msg = null;

        wp_enqueue_style(
            'wpcm-editor-styles',
            WPCM_PLUGIN_URL . 'assets/editor.css',
            [],
            WPCM_VERSION
        );

        wp_enqueue_script(
            'wpcm-editor-scripts',
            WPCM_PLUGIN_URL . 'assets/editor.js',
            ['jquery'],
            WPCM_VERSION,
            true
        );

        wp_localize_script('wpcm-editor-scripts', 'wpcmEditorData', [
            'scrapedData' => $decoded_data,
            'contentLibrary' => $content_library, // Full site content library
            'jsonError' => ($scraped_data && !$decoded_data && !$content_library) ? $json_error_msg : null,
            'dataLength' => $scraped_data ? strlen($scraped_data) : 0,
            'sourceUrl' => $post_id ? get_post_meta($post_id, '_wpcm_source_url', true) : '',
            'assetsUrl' => WPCM_PLUGIN_URL . 'assets/',
            'restUrl' => rest_url('wpcm/v1/'),
            'debug' => true,
            'postId' => $post_id,
            'nonce' => wp_create_nonce('wpcm_nonce'),
            'restNonce' => wp_create_nonce('wp_rest')
        ]);
    }

    /**
     * Debug Admin Notice - LOG
     */
    public function debug_admin_notice()
    {
        if (!isset($_GET['post'])) return;

        $post_id = intval($_GET['post']);
        $log = get_option('wpcm_last_debug_log');

        echo '<div class="notice notice-info is-dismissible" style="border-left-color: #00ff00; padding: 10px; font-family:monospace; font-size:12px;">';
        echo "<p><strong>LAST IMPORT ATTEMPT:</strong><br>";

        if ($log) {
            echo "Time: " . $log['time'] . "<br>";
            echo "Target Page ID in Request: " . $log['target_id'] . "<br>";
            echo "Actual Post ID Written: <strong>" . $log['final_post_id'] . "</strong><br>";
            echo "Blocks Count: " . $log['input_data_blocks'] . "<br>";
            echo "JSON Size: " . $log['json_size'] . " bytes<br>";
            echo "DB Update Result: " . $log['meta_update_result'] . "<br>";
            echo "Strategy: " . $log['strategy'] . "<br>";

            if ($log['final_post_id'] != $post_id) {
                echo "<strong style='color:red'>WARNING: Last import wrote to ID " . $log['final_post_id'] . ", but you are viewing ID $post_id !</strong>";
            }
        } else {
            echo "No import log found yet.";
        }

        echo "</p></div>";
    }

    /**
     * Render admin stránky
     */
    public function render_admin_page()
    {
        if (!current_user_can('manage_options')) {
            return;
        }
?>
        <div class="wrap wpcm-wrap">
            <h1><?php echo esc_html__('Content Migration', 'wp-content-migration'); ?></h1>

            <div class="card">
                <h2><?php echo esc_html__('Historie Importů', 'wp-content-migration'); ?></h2>
                <p><?php echo esc_html__('Zde vidíte posledních 50 importů provedených tímto pluginem.', 'wp-content-migration'); ?></p>
                <button id="wpcm-refresh-history" class="button action"><?php echo esc_html__('Obnovit historii', 'wp-content-migration'); ?></button>
                <br><br>
                <table class="widefat fixed striped" id="wpcm-history-table">
                    <thead>
                        <tr>
                            <th>Datum</th>
                            <th>Název stránky</th>
                            <th>Post ID</th>
                            <th>Bloky</th>
                            <th>Velikost</th>
                            <th>Strategie</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr>
                            <td colspan="6">Načítám data...</td>
                        </tr>
                    </tbody>
                </table>
            </div>

            <br>
            <hr>
            <p>Pro manuální import dat z JSONu použijte JS konzoli nebo REST API.</p>
        </div>
    <?php
    }

    /**
     * Render settings stránky
     */
    public function render_settings_page()
    {
        if (!current_user_can('manage_options')) {
            return;
        }
    ?>
        <div class="wrap wpcm-wrap">
            <h1><?php echo esc_html__('Content Migration - Nastavení', 'wp-content-migration'); ?></h1>
            <form method="post" action="options.php">
                <?php settings_fields('wpcm_settings'); ?>
                <table class="form-table">
                    <!-- Zachováno -->
                </table>
                <?php submit_button(); ?>
            </form>
        </div>
<?php
    }

    /**
     * AJAX handler pro import
     */
    public function ajax_import_content()
    {
        if (!check_ajax_referer('wpcm_nonce', 'nonce', false)) {
            wp_send_json_error(['message' => 'Invalid security token']);
            return;
        }

        if (!current_user_can('manage_options')) {
            wp_send_json_error(['message' => 'Insufficient permissions']);
            return;
        }

        $json_data = isset($_POST['data']) ? json_decode(stripslashes($_POST['data']), true) : null;
        $options = isset($_POST['options']) ? json_decode(stripslashes($_POST['options']), true) : [];

        if (!$json_data || !isset($json_data['pages'])) {
            wp_send_json_error(['message' => 'Invalid JSON data']);
            return;
        }

        $results = ['created' => [], 'errors' => []];

        foreach ($json_data['pages'] as $page_data) {
            try {
                $page_id = $this->import_page($page_data, $options);
                $results['created'][] = ['id' => $page_id, 'title' => $page_data['title']];
            } catch (Exception $e) {
                $results['errors'][] = ['slug' => $page_data['slug'], 'message' => $e->getMessage()];
            }
        }
        wp_send_json_success($results);
    }

    /**
     * Process article content - download images and replace URLs in HTML
     */
    private function process_article_content($article_content, $download_images = true)
    {
        if (empty($article_content) || empty($article_content['html'])) {
            return '';
        }

        $html = $article_content['html'];

        // Download and replace images if enabled
        if ($download_images && !empty($article_content['images'])) {
            foreach ($article_content['images'] as $image) {
                $original_url = $image['src'];

                // Skip if already a local URL
                if (strpos($original_url, home_url()) === 0) {
                    continue;
                }

                // Download the image
                $attachment_id = $this->download_image($original_url);

                if ($attachment_id && !is_wp_error($attachment_id)) {
                    $new_url = wp_get_attachment_url($attachment_id);

                    if ($new_url) {
                        // Replace original URL with new local URL in HTML
                        $html = str_replace($original_url, $new_url, $html);

                        // Also try to replace URL-encoded version
                        $html = str_replace(urlencode($original_url), urlencode($new_url), $html);

                        // Try with data-src attributes
                        $html = preg_replace(
                            '/data-src=["\']' . preg_quote($original_url, '/') . '["\']/',
                            'src="' . esc_attr($new_url) . '"',
                            $html
                        );
                    }
                }
            }
        }

        // Clean up the HTML
        $html = $this->sanitize_article_html($html);

        // Wrap in Gutenberg blocks for better editor compatibility
        $content = $this->convert_html_to_gutenberg_blocks($html);

        return $content;
    }

    /**
     * Sanitize article HTML - remove unwanted tags while preserving content
     */
    private function sanitize_article_html($html)
    {
        // Allow safe HTML tags
        $allowed_tags = [
            'p' => ['class' => [], 'id' => [], 'style' => []],
            'br' => [],
            'strong' => [],
            'b' => [],
            'em' => [],
            'i' => [],
            'u' => [],
            'a' => ['href' => [], 'title' => [], 'target' => [], 'rel' => []],
            'img' => ['src' => [], 'alt' => [], 'title' => [], 'width' => [], 'height' => [], 'class' => [], 'loading' => []],
            'h1' => ['class' => [], 'id' => []],
            'h2' => ['class' => [], 'id' => []],
            'h3' => ['class' => [], 'id' => []],
            'h4' => ['class' => [], 'id' => []],
            'h5' => ['class' => [], 'id' => []],
            'h6' => ['class' => [], 'id' => []],
            'ul' => ['class' => []],
            'ol' => ['class' => [], 'start' => [], 'type' => []],
            'li' => ['class' => []],
            'blockquote' => ['class' => [], 'cite' => []],
            'pre' => ['class' => []],
            'code' => ['class' => []],
            'table' => ['class' => []],
            'thead' => [],
            'tbody' => [],
            'tr' => [],
            'th' => ['colspan' => [], 'rowspan' => []],
            'td' => ['colspan' => [], 'rowspan' => []],
            'figure' => ['class' => []],
            'figcaption' => [],
            'div' => ['class' => [], 'id' => []],
            'span' => ['class' => [], 'style' => []],
            'iframe' => ['src' => [], 'width' => [], 'height' => [], 'frameborder' => [], 'allowfullscreen' => [], 'allow' => []],
            'video' => ['src' => [], 'controls' => [], 'width' => [], 'height' => [], 'poster' => []],
            'source' => ['src' => [], 'type' => []],
        ];

        return wp_kses($html, $allowed_tags);
    }

    /**
     * Convert HTML to Gutenberg blocks
     */
    private function convert_html_to_gutenberg_blocks($html)
    {
        // Parse HTML and convert to Gutenberg blocks
        $blocks = [];

        // Use DOMDocument to parse HTML
        $dom = new DOMDocument();
        libxml_use_internal_errors(true);
        $dom->loadHTML('<?xml encoding="UTF-8"><div>' . $html . '</div>', LIBXML_HTML_NOIMPLIED | LIBXML_HTML_NODEFDTD);
        libxml_clear_errors();

        $wrapper = $dom->getElementsByTagName('div')->item(0);

        if (!$wrapper) {
            // Fallback: wrap in a single HTML block
            return '<!-- wp:html -->' . $html . '<!-- /wp:html -->';
        }

        foreach ($wrapper->childNodes as $node) {
            if ($node->nodeType !== XML_ELEMENT_NODE) {
                continue;
            }

            $tag = strtolower($node->nodeName);
            $innerHTML = $this->get_inner_html($node);

            switch ($tag) {
                case 'p':
                    if (trim($innerHTML)) {
                        $blocks[] = '<!-- wp:paragraph -->' . "\n" . '<p>' . $innerHTML . '</p>' . "\n" . '<!-- /wp:paragraph -->';
                    }
                    break;

                case 'h1':
                case 'h2':
                case 'h3':
                case 'h4':
                case 'h5':
                case 'h6':
                    $level = (int) substr($tag, 1);
                    $blocks[] = '<!-- wp:heading {"level":' . $level . '} -->' . "\n" . '<' . $tag . '>' . $innerHTML . '</' . $tag . '>' . "\n" . '<!-- /wp:heading -->';
                    break;

                case 'ul':
                    $blocks[] = '<!-- wp:list -->' . "\n" . '<ul>' . $innerHTML . '</ul>' . "\n" . '<!-- /wp:list -->';
                    break;

                case 'ol':
                    $blocks[] = '<!-- wp:list {"ordered":true} -->' . "\n" . '<ol>' . $innerHTML . '</ol>' . "\n" . '<!-- /wp:list -->';
                    break;

                case 'blockquote':
                    $blocks[] = '<!-- wp:quote -->' . "\n" . '<blockquote class="wp-block-quote">' . $innerHTML . '</blockquote>' . "\n" . '<!-- /wp:quote -->';
                    break;

                case 'pre':
                    $blocks[] = '<!-- wp:code -->' . "\n" . '<pre class="wp-block-code"><code>' . $innerHTML . '</code></pre>' . "\n" . '<!-- /wp:code -->';
                    break;

                case 'figure':
                    // Check if it contains an image
                    $img = $node->getElementsByTagName('img')->item(0);
                    if ($img) {
                        $src = $img->getAttribute('src');
                        $alt = $img->getAttribute('alt');
                        $blocks[] = '<!-- wp:image -->' . "\n" . '<figure class="wp-block-image"><img src="' . esc_url($src) . '" alt="' . esc_attr($alt) . '"/></figure>' . "\n" . '<!-- /wp:image -->';
                    } else {
                        $blocks[] = '<!-- wp:html -->' . $dom->saveHTML($node) . '<!-- /wp:html -->';
                    }
                    break;

                case 'img':
                    $src = $node->getAttribute('src');
                    $alt = $node->getAttribute('alt');
                    $blocks[] = '<!-- wp:image -->' . "\n" . '<figure class="wp-block-image"><img src="' . esc_url($src) . '" alt="' . esc_attr($alt) . '"/></figure>' . "\n" . '<!-- /wp:image -->';
                    break;

                case 'table':
                    $blocks[] = '<!-- wp:table -->' . "\n" . '<figure class="wp-block-table"><table>' . $innerHTML . '</table></figure>' . "\n" . '<!-- /wp:table -->';
                    break;

                case 'iframe':
                    $src = $node->getAttribute('src');
                    // Check if it's a video embed
                    if (strpos($src, 'youtube') !== false || strpos($src, 'vimeo') !== false) {
                        $blocks[] = '<!-- wp:embed {"url":"' . esc_url($src) . '","type":"video"} -->' . "\n" . '<figure class="wp-block-embed is-type-video"><div class="wp-block-embed__wrapper">' . $src . '</div></figure>' . "\n" . '<!-- /wp:embed -->';
                    } else {
                        $blocks[] = '<!-- wp:html -->' . $dom->saveHTML($node) . '<!-- /wp:html -->';
                    }
                    break;

                case 'div':
                    // Recursively process div content
                    if (trim($innerHTML)) {
                        $blocks[] = $this->convert_html_to_gutenberg_blocks($innerHTML);
                    }
                    break;

                default:
                    // Wrap unknown elements in HTML block
                    $nodeHtml = $dom->saveHTML($node);
                    if (trim($nodeHtml)) {
                        $blocks[] = '<!-- wp:html -->' . $nodeHtml . '<!-- /wp:html -->';
                    }
                    break;
            }
        }

        return implode("\n\n", array_filter($blocks));
    }

    /**
     * Get inner HTML of a DOM node
     */
    private function get_inner_html($node)
    {
        $innerHTML = '';
        foreach ($node->childNodes as $child) {
            $innerHTML .= $node->ownerDocument->saveHTML($child);
        }
        return $innerHTML;
    }

    private function build_gutenberg_content($blocks, $download_images = true)
    {
        $content_parts = [];
        foreach ($blocks as $block) {
            $block_name = $block['blockName'];
            $acf_data = $block['acfData'];
            if ($download_images) {
                $acf_data = $this->process_images($acf_data);
            }
            $block_content = '<!-- wp:' . esc_html($block_name) . ' ' . wp_json_encode([
                'name' => $block_name,
                'data' => $acf_data,
            ]) . ' /-->';
            $content_parts[] = $block_content;
        }
        return implode("\n\n", $content_parts);
    }

    /**
     * AJAX Sideload Image
     */
    public function ajax_sideload_image()
    {
        if (!check_ajax_referer('wpcm_nonce', 'nonce', false)) {
            wp_send_json_error(['message' => 'Invalid nonce']);
            return;
        }

        if (!current_user_can('upload_files')) {
            wp_send_json_error(['message' => 'Insufficient permissions']);
            return;
        }

        $url = isset($_POST['url']) ? esc_url_raw($_POST['url']) : '';
        if (!$url) {
            wp_send_json_error(['message' => 'No URL provided']);
            return;
        }

        $id = $this->download_image($url);
        if ($id) {
            wp_send_json_success([
                'id'  => $id,
                'url' => wp_get_attachment_url($id)
            ]);
        } else {
            wp_send_json_error(['message' => 'Failed to download image']);
        }
    }

    /**
     * AJAX Get History
     */
    public function ajax_get_history()
    {
        if (!check_ajax_referer('wpcm_nonce', 'nonce', false)) {
            wp_send_json_error(['message' => 'Invalid nonce']);
            return;
        }

        if (!current_user_can('manage_options')) {
            wp_send_json_error(['message' => 'Insufficient permissions']);
            return;
        }

        $history = get_option('wpcm_import_history', []);
        if (!is_array($history)) {
            $history = [];
        }

        // Reverse to show newest first
        $history = array_reverse($history);

        wp_send_json_success($history);
    }

    private function build_html_content($blocks, $download_images = true)
    {
        $html_parts = [];
        foreach ($blocks as $block) {
            $acf = $block['acfData'];
            // Try to find HTML content in mapped ACF data or fallback to some meaningful text
            $html = '';

            // 1. Explicit HTML field
            if (!empty($acf['content_html'])) $html = $acf['content_html'];
            elseif (!empty($acf['section_html'])) $html = $acf['section_html'];
            elseif (!empty($acf['block_content'])) $html = $acf['block_content'];

            // 2. Fallback to Text content wrapped in p/h2
            else {
                if (!empty($acf['title'])) $html .= '<h2>' . esc_html($acf['title']) . '</h2>';
                if (!empty($acf['text'])) $html .= '<div>' . wp_kses_post($acf['text']) . '</div>';
                if (!empty($acf['content'])) $html .= '<div>' . wp_kses_post($acf['content']) . '</div>';
            }

            // 3. Images - append if found
            if ($download_images) {
                // Determine image URL from fields
                $img_url = null;
                if (!empty($acf['image'])) $img_url = $acf['image'];
                elseif (!empty($acf['section_image'])) $img_url = $acf['section_image'];

                if ($img_url && is_string($img_url)) {
                    // Sideload
                    $att_id = $this->download_image($img_url);
                    if ($att_id && !is_wp_error($att_id)) {
                        $src = wp_get_attachment_url($att_id);
                        $html .= '<figure class="wp-block-image"><img src="' . esc_url($src) . '" alt=""/></figure>';
                    }
                }
            }

            if (!empty($html)) {
                $html_parts[] = '<!-- wp:group {"layout":{"type":"constrained"}} -->
<div class="wp-block-group">' . $html . '</div>
<!-- /wp:group -->';
            }
        }
        return implode("\n\n", $html_parts);
    }

    private function process_images($data)
    {
        if (!is_array($data)) return $data;
        foreach ($data as $key => $value) {
            if (is_string($value) && filter_var($value, FILTER_VALIDATE_URL)) {
                $ext = strtolower(pathinfo(parse_url($value, PHP_URL_PATH), PATHINFO_EXTENSION));
                if (in_array($ext, ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'])) {
                    $attachment_id = $this->download_image($value);
                    if ($attachment_id) $data[$key] = $attachment_id;
                }
            } elseif (is_array($value)) {
                $data[$key] = $this->process_images($value);
            }
        }
        return $data;
    }

    private function download_image($url)
    {
        require_once(ABSPATH . 'wp-admin/includes/file.php');
        require_once(ABSPATH . 'wp-admin/includes/media.php');
        require_once(ABSPATH . 'wp-admin/includes/image.php');
        $existing = $this->get_attachment_by_url($url);
        if ($existing) return $existing;
        $tmp = download_url($url);
        if (is_wp_error($tmp)) return false;
        $file_array = [
            'name' => basename(parse_url($url, PHP_URL_PATH)),
            'tmp_name' => $tmp,
        ];
        $attachment_id = media_handle_sideload($file_array, 0);
        if (!is_wp_error($attachment_id)) update_post_meta($attachment_id, '_wpcm_source_url', $url);
        return is_wp_error($attachment_id) ? false : $attachment_id;
    }

    private function get_attachment_by_url($url)
    {
        global $wpdb;
        $attachment_id = $wpdb->get_var($wpdb->prepare(
            "SELECT post_id FROM {$wpdb->postmeta} WHERE meta_key = '_wpcm_source_url' AND meta_value = %s LIMIT 1",
            $url
        ));
        return $attachment_id ? intval($attachment_id) : false;
    }
}

// Inicializace pluginu
WP_Content_Migration::get_instance();
