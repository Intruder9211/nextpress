/** A preview-only must-use plugin. It is never part of the generated plugin or ZIP. */
export function helperPlugin(slug: string): string {
  const activate = `nextpress_${slug.replace(/-/g, '_')}_activate`;
  return `<?php
/** NEXTPRESS preview helper: applies new builds and reloads open pages. */
defined( 'ABSPATH' ) || exit;

function nextpress_preview_build() {
	return (string) @file_get_contents( __DIR__ . '/build.txt' );
}

// Create pages and records that a rebuild added, without reactivating by hand.
add_action(
	'init',
	function () {
		$build = nextpress_preview_build();
		if ( function_exists( '${activate}' ) && get_option( 'nextpress_preview_build' ) !== $build ) {
			update_option( 'nextpress_preview_build', $build );
			${activate}();
		}
	},
	20
);

add_action(
	'wp_footer',
	function () {
		$url = wp_json_encode( content_url( 'mu-plugins/build.txt' ) );
		echo '<script id="nextpress-reload">(function(){var seen=' . wp_json_encode( nextpress_preview_build() ) . ';'
			. 'setInterval(function(){fetch(' . $url . '+"?t="+Date.now(),{cache:"no-store"})'
			. '.then(function(r){return r.ok?r.text():seen}).then(function(v){if(v&&v!==seen){location.reload()}})'
			. '.catch(function(){})},1000)})();</script>';
	},
	100
);
`;
}
