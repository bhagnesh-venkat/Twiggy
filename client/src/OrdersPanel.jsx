import { STEPS } from './chatState.js';

const LABEL = {
  PLACED: 'Order placed',
  ACCEPTED: 'Restaurant accepted',
  PREPARING: 'Being prepared',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

export default function OrdersPanel({ orders }) {
  return (
    <section className="card">
      <h3>Your orders</h3>
      {orders.length === 0 && <p className="muted">No orders yet.</p>}
      {orders.slice(0, 5).map((o) => {
        const at = STEPS.indexOf(o.status);
        return (
          <div key={o.order_id} className={`order ${o.status === 'CANCELLED' ? 'cancelled' : ''}`}>
            <div className="order-head">
              <strong>{o.order_id}</strong>
              <span className={`badge ${o.status.toLowerCase()}`}>{LABEL[o.status] ?? o.status}</span>
            </div>
            <p className="small muted">{o.restaurant.name} · ₹{o.total}</p>
            {o.status !== 'CANCELLED' && (
              <>
                <div className="steps" aria-hidden="true">
                  {STEPS.map((s, i) => <i key={s} className={i <= at ? 'done' : ''} />)}
                </div>
                <p className="small muted">{o.status === 'DELIVERED' ? 'Enjoy your meal!' : `About ${o.minutes_remaining} min left`}</p>
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}
