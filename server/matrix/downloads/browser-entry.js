'use strict';

// Element requires Web Crypto. Plain HTTP browsers use the download page;
// secure web origins and the desktop app keep the original entry point.
if (window.location.protocol === 'http:' && window.isSecureContext !== true) {
  window.location.replace('/downloads/');
}
