// The order summary Genie shows before anything is placed.
export default function PreviewCard({ preview }) {
  return (
    <div className="preview">
      <div className="preview-head">
        <strong>Order summary</strong>
        <span>{preview.restaurant.name}</span>
      </div>
      <ul>
        {preview.items.map((i) => (
          <li key={i.dish_id}><span>{i.quantity} × {i.name}</span><span>₹{i.line_total}</span></li>
        ))}
      </ul>
      <div className="preview-total"><span>Total</span><strong>₹{preview.total}</strong></div>
      <p className="muted small">Arrives in about {preview.eta_minutes} min · {preview.delivery_address}</p>
      {preview.warnings.map((w) => (
        <p key={w.code} className="warn">⚠ {w.message}</p>
      ))}
    </div>
  );
}
