export function requestCompletion(config, messages, signal) {
  return fetch(config.endpoint, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + config.key,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ model: config.model, messages }),
    redirect: 'error',
    signal,
  });
}
