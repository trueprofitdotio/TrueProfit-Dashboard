import React from 'react';
import { PRODUCTS } from '../types';

/* The product switch.

   Product started as a column with a per-row picker and a filter control in
   each view — three places to think about one fact. It is now one control:
   whichever product is lit is what the workspace is about, and everything on
   screen is that product's. The progress table shows that product's deals,
   the dashboard reports that product's videos, and a deal created while a
   product is lit is filed under it.

   It is the segmented track the affiliate view already ranks by, not a new
   kind of control: a sunken rail, the live option raised on white with the
   single elevation step. One option is always on — there is no "all
   products" state, because the question this answers is which product am I
   looking at, and the answer is never both. */
const ProductSwitch: React.FC<{
    value: string;
    onChange: (product: string) => void;
    /** Named for whatever it sits beside, so two switches on one screen are
     *  still two distinct controls to a screen reader. */
    label?: string;
}> = ({ value, onChange, label = 'Product' }) => (
    <div
        className="flex h-10 w-fit shrink-0 items-center gap-0.5 rounded-[3px] border border-[var(--tp-rule)] bg-[var(--tp-surface-sunken)] p-0.5"
        role="group"
        aria-label={label}
    >
        {PRODUCTS.map(product => (
            <button
                key={product}
                type="button"
                onClick={() => onChange(product)}
                aria-pressed={value === product}
                className={`h-full rounded-[3px] px-4 text-[12.5px] font-semibold transition-all ${
                    value === product
                        ? 'bg-[var(--tp-surface)] text-[var(--tp-ink)] shadow-[var(--tp-elev-1)]'
                        : 'text-[var(--tp-muted)] hover:text-[var(--tp-ink)]'
                }`}
            >
                {product}
            </button>
        ))}
    </div>
);

export default ProductSwitch;
