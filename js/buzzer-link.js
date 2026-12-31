// رد و بدل پیام بین دستگاه راوی و گوشی‌ها، از راه سرویس‌های عمومی MQTT.
// هر پیام هم‌زمان از همه‌ی سرویس‌ها فرستاده می‌شود تا کند یا قطع بودن یکی بازی را متوقف نکند؛
// پس هر پیام ممکن است چند بار یا نامرتب برسد و گیرنده باید با آن کنار بیاید.
const BUZZER_BROKERS = [
  { host: "broker.emqx.io", port: 8084 },
  { host: "broker.hivemq.com", port: 8884 },
  { host: "test.mosquitto.org", port: 8081 },
];

// room کد اتاق و self نام گیرنده‌ی همین صفحه است
function openBuzzerLink({ room, self, onMessage, onStatus }) {
  const topic = (name) => `buzzergame/${room}/${name}`;
  let closed = false;
  const lines = BUZZER_BROKERS.map((broker) => {
    const line = { client: null, up: false, retryId: null };

    function connect() {
      if (closed) return;
      const id = "bg" + Math.random().toString(36).slice(2, 14);
      const client = (line.client = new Paho.Client(broker.host, broker.port, "/mqtt", id));
      client.onConnectionLost = lost;
      client.onMessageArrived = (m) => {
        let msg = null;
        try {
          msg = JSON.parse(m.payloadString);
        } catch {}
        if (!closed && msg && typeof msg === "object") onMessage(msg);
      };
      try {
        client.connect({
          useSSL: broker.ssl !== false,
          timeout: 8,
          keepAliveInterval: 20,
          onSuccess: () => {
            if (closed) return disconnect(client);
            client.subscribe(topic(self), {
              onSuccess: () => {
                line.up = true;
                onStatus();
              },
            });
          },
          onFailure: lost,
        });
      } catch {
        lost();
      }
    }

    function lost() {
      line.up = false;
      if (closed) return;
      onStatus();
      clearTimeout(line.retryId);
      line.retryId = setTimeout(connect, 2500);
    }

    connect();
    return line;
  });

  function disconnect(client) {
    try {
      client.disconnect();
    } catch {}
  }

  return {
    isUp: () => lines.some((l) => l.up),
    count: () => lines.filter((l) => l.up).length,
    send(to, msg) {
      const text = JSON.stringify(msg);
      lines.forEach((l) => {
        if (!l.up) return;
        try {
          l.client.send(topic(to), text, 0, false);
        } catch {}
      });
    },
    close() {
      closed = true;
      lines.forEach((l) => {
        clearTimeout(l.retryId);
        disconnect(l.client);
      });
    },
  };
}
