/**
 * Fixed PHP for editable and dynamic content. Only __FN__ is substituted, with a name
 * derived from the validated slug. Design content is read from data/content.json.
 */
const RUNTIME = String.raw`<?php
defined( 'ABSPATH' ) || exit;

function __FN___content() {
	static $content = null;
	if ( null === $content ) {
		$content = json_decode( file_get_contents( __DIR__ . '/../data/content.json' ), true );
	}
	return $content;
}

/** Escapes one value for the place it is printed. */
function __FN___escape( $value, $kind ) {
	$value = __FN___links( (string) $value );
	if ( 'url' === $kind ) {
		return esc_url( $value );
	}
	if ( 'html' === $kind ) {
		return wp_kses_post( $value );
	}
	return 'attr' === $kind ? esc_attr( $value ) : esc_html( $value );
}

function __FN___clean( $value, $kind ) {
	$value = trim( (string) $value );
	if ( 'url' === $kind ) {
		// Keep design placeholders intact; esc_url_raw would mangle the braces.
		return 0 === strpos( $value, '{{nextpress:' ) ? sanitize_text_field( $value ) : esc_url_raw( $value );
	}
	return 'html' === $kind ? wp_kses_post( $value ) : sanitize_text_field( $value );
}

/** A single editable field: the saved value, or the design's own when nothing is saved. */
function __FN___field( $page, $key ) {
	$content = __FN___content();
	if ( ! isset( $content['pages'][ $page ][ $key ] ) ) {
		return '';
	}
	$field = $content['pages'][ $page ][ $key ];
	$value = __FN___saved( $field, get_queried_object_id() );
	return __FN___escape( null === $value || '' === $value ? $field['default'] : $value, $field['kind'] );
}

/**
 * The saved value of a field, or null. Looks under the current name first, then under names
 * and places an earlier build may have used (shared or per page, settings or page fields).
 */
function __FN___saved( $field, $post_id ) {
	$option = (array) get_option( '__FN___options', array() );
	$meta   = $post_id ? (array) get_post_meta( $post_id, '___FN___fields', true ) : array();
	$places = 'global' === $field['scope'] ? array( $option, $meta ) : array( $meta, $option );
	foreach ( $places as $values ) {
		foreach ( array_merge( array( $field['store'] ), $field['aliases'] ) as $name ) {
			if ( isset( $values[ $name ] ) && '' !== $values[ $name ] ) {
				return $values[ $name ];
			}
		}
		// An explicit blank under the current name means "use the design".
		if ( isset( $values[ $field['store'] ] ) ) {
			return '';
		}
	}
	return null;
}

/** Renders every published record of a repeating block with the design's item markup. */
function __FN___repeat( $id ) {
	$content = __FN___content();
	if ( ! isset( $content['repeats'][ $id ] ) ) {
		return '';
	}
	$repeat = $content['repeats'][ $id ];
	$posts  = get_posts(
		array(
			'post_type'   => $repeat['post_type'],
			'post_status' => 'publish',
			'orderby'     => 'menu_order',
			'order'       => 'ASC',
			'numberposts' => -1,
		)
	);
	$html = '';
	foreach ( $posts as $post ) {
		$values = (array) get_post_meta( $post->ID, '___FN___item', true );
		// The line break keeps the spacing that inline-block layouts rely on.
		$html .= "\n" . preg_replace_callback(
			'/\{\{nextpress:item:([^}]+)\}\}/',
			function ( $match ) use ( $repeat, $values ) {
				$key = $match[1];
				if ( ! isset( $repeat['fields'][ $key ] ) ) {
					return '';
				}
				// A field added to the design after this record was created shows the design's value.
				$field = $repeat['fields'][ $key ];
				return __FN___escape( isset( $values[ $key ] ) ? $values[ $key ] : $field['default'], $field['kind'] );
			},
			$repeat['template']
		);
	}
	return __FN___links( $html );
}

add_action(
	'init',
	function () {
		foreach ( __FN___content()['repeats'] as $repeat ) {
			register_post_type(
				$repeat['post_type'],
				array(
					'label'    => $repeat['label'],
					'public'   => false,
					'show_ui'  => true,
					'supports' => array( 'title', 'page-attributes' ),
				)
			);
		}
	}
);

/** Copies the design's items into records, once per block. */
function __FN___seed() {
	foreach ( __FN___content()['repeats'] as $repeat ) {
		$flag = '__FN___seeded_' . $repeat['post_type'];
		if ( get_option( $flag ) ) {
			continue;
		}
		foreach ( $repeat['items'] as $order => $item ) {
			$id = wp_insert_post(
				array(
					'post_type'   => $repeat['post_type'],
					'post_status' => 'publish',
					'post_title'  => wp_slash( $item['title'] ),
					'menu_order'  => $order,
				)
			);
			if ( $id && ! is_wp_error( $id ) ) {
				update_post_meta( $id, '___FN___item', wp_slash( $item['values'] ) );
			}
		}
		update_option( $flag, 1 );
	}
}

/* ---------- Admin ---------- */

function __FN___values( $fields, $post_id ) {
	$values = array();
	foreach ( $fields as $key => $field ) {
		$values[ $key ] = (string) __FN___saved( $field, $post_id );
	}
	return $values;
}

function __FN___inputs( $name, $fields, $values ) {
	foreach ( $fields as $key => $field ) {
		$value = isset( $values[ $key ] ) ? $values[ $key ] : '';
		$id    = '__FN__-' . md5( $name . $key );
		echo '<p><label for="' . esc_attr( $id ) . '"><strong>' . esc_html( $field['label'] ) . '</strong></label><br>';
		$attributes = 'class="large-text" id="' . esc_attr( $id ) . '" name="' . esc_attr( $name . '[' . $key . ']' ) . '"';
		$hint       = isset( $field['default'] ) ? $field['default'] : '';
		if ( 'html' === $field['kind'] ) {
			echo '<textarea rows="3" ' . $attributes . ' placeholder="' . esc_attr( $hint ) . '">' . esc_textarea( $value ) . '</textarea>';
		} else {
			echo '<input type="text" ' . $attributes . ' value="' . esc_attr( $value ) . '" placeholder="' . esc_attr( $hint ) . '">';
		}
		echo '</p>';
	}
}

/** Updates the submitted fields and keeps every other stored value. */
function __FN___sanitize( $input, $fields, $existing ) {
	$clean = is_array( $existing ) ? $existing : array();
	foreach ( $fields as $key => $field ) {
		if ( isset( $input[ $key ] ) && is_string( $input[ $key ] ) ) {
			$value = __FN___clean( $input[ $key ], $field['kind'] );
			// Do not create blank entries: they would hide a value saved under an older name.
			if ( '' !== $value || isset( $clean[ $key ] ) ) {
				$clean[ $key ] = $value;
			}
		}
	}
	return $clean;
}

/** Fields of one scope, keyed by storage key. */
function __FN___stored( $scope, $page = null ) {
	$fields = array();
	foreach ( __FN___content()['pages'] as $name => $items ) {
		if ( null !== $page && $page !== $name ) {
			continue;
		}
		foreach ( $items as $field ) {
			if ( $scope === $field['scope'] ) {
				$fields[ $field['store'] ] = $field;
			}
		}
	}
	return $fields;
}

add_action(
	'admin_init',
	function () {
		register_setting(
			'__FN__',
			'__FN___options',
			array(
				'type'              => 'array',
				'sanitize_callback' => function ( $input ) {
					return __FN___sanitize( (array) $input, __FN___stored( 'global' ), get_option( '__FN___options', array() ) );
				},
			)
		);
	}
);

add_action(
	'admin_menu',
	function () {
		if ( ! __FN___stored( 'global' ) ) {
			return;
		}
		$title = __FN___content()['name'];
		add_menu_page(
			$title,
			$title,
			'manage_options',
			'__FN__',
			function () use ( $title ) {
				if ( ! current_user_can( 'manage_options' ) ) {
					return;
				}
				echo '<div class="wrap"><h1>' . esc_html( $title ) . '</h1><p>Leave a field empty to use the design\'s original content.</p><form method="post" action="options.php">';
				settings_fields( '__FN__' );
				__FN___inputs( '__FN___options', __FN___stored( 'global' ), __FN___values( __FN___stored( 'global' ), 0 ) );
				submit_button();
				echo '</form></div>';
			}
		);
	}
);

function __FN___repeat_for( $post_type ) {
	foreach ( __FN___content()['repeats'] as $repeat ) {
		if ( $repeat['post_type'] === $post_type ) {
			return $repeat;
		}
	}
	return null;
}

add_action(
	'add_meta_boxes',
	function ( $post_type, $post ) {
		$repeat = __FN___repeat_for( $post_type );
		if ( $repeat ) {
			add_meta_box(
				'__FN___item',
				'Content',
				function ( $post ) use ( $repeat ) {
					wp_nonce_field( '__FN___save', '__FN___nonce' );
					__FN___inputs( '__FN___item', $repeat['fields'], (array) get_post_meta( $post->ID, '___FN___item', true ) );
				},
				$post_type,
				'normal',
				'high'
			);
			return;
		}
		$name   = 'page' === $post_type ? (string) get_post_meta( $post->ID, '___FN___page', true ) : '';
		$fields = $name ? __FN___stored( 'page', $name ) : array();
		if ( $fields ) {
			add_meta_box(
				'__FN___fields',
				__FN___content()['name'] . ' content',
				function ( $post ) use ( $fields ) {
					wp_nonce_field( '__FN___save', '__FN___nonce' );
					echo '<p>Leave a field empty to use the design\'s original content.</p>';
					__FN___inputs( '__FN___fields', $fields, __FN___values( $fields, $post->ID ) );
				},
				'page',
				'normal',
				'high'
			);
		}
	},
	10,
	2
);

add_action(
	'save_post',
	function ( $post_id, $post ) {
		if ( ! isset( $_POST['__FN___nonce'] )
			|| ! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['__FN___nonce'] ) ), '__FN___save' )
			|| ! current_user_can( 'edit_post', $post_id )
			|| wp_is_post_revision( $post_id ) ) {
			return;
		}
		$repeat = __FN___repeat_for( $post->post_type );
		if ( $repeat && isset( $_POST['__FN___item'] ) ) {
			$clean = __FN___sanitize( (array) wp_unslash( $_POST['__FN___item'] ), $repeat['fields'], get_post_meta( $post_id, '___FN___item', true ) );
			update_post_meta( $post_id, '___FN___item', wp_slash( $clean ) );
		}
		if ( 'page' === $post->post_type && isset( $_POST['__FN___fields'] ) ) {
			$name  = (string) get_post_meta( $post_id, '___FN___page', true );
			$clean = __FN___sanitize( (array) wp_unslash( $_POST['__FN___fields'] ), __FN___stored( 'page', $name ), get_post_meta( $post_id, '___FN___fields', true ) );
			update_post_meta( $post_id, '___FN___fields', wp_slash( $clean ) );
		}
	},
	10,
	2
);
`;

export const runtimeFile = (prefix: string): string => RUNTIME.replace(/__FN__/g, prefix);
