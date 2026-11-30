self.addEventListener('notificationclick', event => {
  event.notification.close();
  const targetUrl = new URL(event.notification.data?.url || '/', self.location.origin).href;

  event.waitUntil((async () => {
    const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = clientList[0];
    if (client) {
      await client.focus();
      if ('navigate' in client) await client.navigate(targetUrl);
      return;
    }
    await self.clients.openWindow(targetUrl);
  })());
});
