'use strict';

const address = new URL(window.location.origin);
if (address.port === '31080') address.port = '30180';

const field = document.getElementById('server-url');
field.value = address.origin;
field.addEventListener('click', () => field.select());
