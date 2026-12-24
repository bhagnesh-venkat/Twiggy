export default function CartPanel({ cart, budget }) {
  const items = cart?.items ?? [];
  const over = cart && cart.subtotal > budget;
  return (
    <section className="card">
      <h3>Your cart</h3>
      {items.length === 0 ? (
        <p className="muted">Nothing yet. Tell Genie what you feel like eating.</p>
      ) : (
        <>
          <p className="small muted">{cart.restaurant?.name}</p>
          <ul className="cart-items">
            {items.map((i) => (
              <li key={i.dish_id}>
                <span>{i.quantity} × {i.name}</span>
                <span>₹{i.line_total}</span>
              </li>
            ))}
          </ul>
          <div className="cart-total"><span>Subtotal</span><strong>₹{cart.subtotal}</strong></div>
          <div className="meter" aria-label="Budget used">
            <div className={over ? 'over' : ''} style={{ width: `${Math.min(100, (cart.subtotal / budget) * 100)}%` }} />
          </div>
          <p className={`small ${over ? 'warn' : 'muted'}`}>{over ? `Over your budget of ₹${budget}` : `Budget ₹${budget}`}</p>
        </>
      )}
    </section>
  );
}
