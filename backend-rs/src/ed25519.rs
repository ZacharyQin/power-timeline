//! Minimal, dependency-free RFC 8032 Ed25519 signature verification using sha2::Sha512.
use sha2::{Digest, Sha512};

type Gf = [i64; 16];

const GF0: Gf = [0; 16];
const GF1: Gf = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const D: Gf = [
    0x78a3, 0x1359, 0x4dca, 0x75eb, 0xd8ab, 0x4141, 0x0a4d, 0x0070, 0xe898, 0x7779, 0x4079,
    0x8cc7, 0xfe73, 0x2b6f, 0x6cee, 0x5203,
];
const D2: Gf = [
    0xf159, 0x26b2, 0x9b94, 0xebd6, 0xb156, 0x8283, 0x149a, 0x00e0, 0xd130, 0xeef3, 0x80f2,
    0x198e, 0xfce7, 0x56df, 0xd9dc, 0x2406,
];
const X_BASE: Gf = [
    0xd51a, 0x8f25, 0x2d60, 0xc956, 0xa7b2, 0x9525, 0xc760, 0x692c, 0xdc5c, 0xfdd6, 0xe231,
    0xc0a4, 0x53fe, 0xcd6e, 0x36d3, 0x2169,
];
const Y_BASE: Gf = [
    0x6658, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666,
    0x6666, 0x6666, 0x6666, 0x6666, 0x6666,
];
const I_CONST: Gf = [
    0xa0b0, 0x4a0e, 0x1b27, 0xc4ee, 0xe478, 0xad2f, 0x1806, 0x2f43, 0xd7a7, 0x3dfb, 0x0099,
    0x2b4d, 0xdf0b, 0x4fc1, 0x2480, 0x2b83,
];
const L_ORDER: [u8; 32] = [
    0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde,
    0x14, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x10,
];

/// All 8 small-order points on Curve25519 (order dividing 8), rejected strictly per ZIP-215/strict Ed25519.
const SMALL_ORDER_POINTS: [[u8; 32]; 8] = [
    [
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00,
    ],
    [
        0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00,
    ],
    [
        0x26, 0xe8, 0x95, 0x8f, 0xc2, 0xb2, 0x27, 0xb0, 0x45, 0xc3, 0xf4, 0x89, 0xf2, 0xef, 0x98,
        0xf0, 0xd5, 0xdf, 0xac, 0x05, 0xd3, 0xc6, 0x33, 0x39, 0xb1, 0x38, 0x02, 0x88, 0x6d, 0x53,
        0xfc, 0x05,
    ],
    [
        0xc7, 0x17, 0x6a, 0x70, 0x3d, 0x4d, 0xd8, 0x4f, 0xba, 0x3c, 0x0b, 0x76, 0x0d, 0x10, 0x67,
        0x0f, 0x2a, 0x20, 0x53, 0xfa, 0x2c, 0x39, 0xcc, 0xc6, 0x4e, 0xc7, 0xfd, 0x77, 0x92, 0xac,
        0x03, 0x7a,
    ],
    [
        0xec, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0x7f,
    ],
    [
        0x26, 0xe8, 0x95, 0x8f, 0xc2, 0xb2, 0x27, 0xb0, 0x45, 0xc3, 0xf4, 0x89, 0xf2, 0xef, 0x98,
        0xf0, 0xd5, 0xdf, 0xac, 0x05, 0xd3, 0xc6, 0x33, 0x39, 0xb1, 0x38, 0x02, 0x88, 0x6d, 0x53,
        0xfc, 0x85,
    ],
    [
        0xc7, 0x17, 0x6a, 0x70, 0x3d, 0x4d, 0xd8, 0x4f, 0xba, 0x3c, 0x0b, 0x76, 0x0d, 0x10, 0x67,
        0x0f, 0x2a, 0x20, 0x53, 0xfa, 0x2c, 0x39, 0xcc, 0xc6, 0x4e, 0xc7, 0xfd, 0x77, 0x92, 0xac,
        0x03, 0xfa,
    ],
    [
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x80,
    ],
];

fn ct_eq_32(a: &[u8; 32], b: &[u8; 32]) -> bool {
    let mut diff = 0u8;
    for i in 0..32 {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

fn is_small_order(p: &[u8; 32]) -> bool {
    SMALL_ORDER_POINTS.iter().any(|sp| ct_eq_32(p, sp))
}

fn car25519(o: &mut Gf) {
    for i in 0..16 {
        o[i] += 1 << 16;
        let c = o[i] >> 16;
        if i < 15 {
            o[i + 1] += c - 1;
        } else {
            o[0] += 38 * (c - 1);
        }
        o[i] -= c << 16;
    }
}

fn sel25519(p: &mut Gf, q: &mut Gf, b: i64) {
    let c = !(b - 1);
    for i in 0..16 {
        let t = c & (p[i] ^ q[i]);
        p[i] ^= t;
        q[i] ^= t;
    }
}

fn pack25519(n: &Gf) -> [u8; 32] {
    let mut t = *n;
    car25519(&mut t);
    car25519(&mut t);
    car25519(&mut t);
    let mut m = GF0;
    for _ in 0..2 {
        m[0] = t[0] - 0xffed;
        for i in 1..15 {
            m[i] = t[i] - 0xffff - ((m[i - 1] >> 16) & 1);
            m[i - 1] &= 0xffff;
        }
        m[15] = t[15] - 0x7fff - ((m[14] >> 16) & 1);
        let b = (m[15] >> 16) & 1;
        m[14] &= 0xffff;
        sel25519(&mut t, &mut m, 1 - b);
    }
    let mut o = [0u8; 32];
    for i in 0..16 {
        o[2 * i] = (t[i] & 0xff) as u8;
        o[2 * i + 1] = ((t[i] >> 8) & 0xff) as u8;
    }
    o
}

fn unpack25519(n: &[u8; 32]) -> Gf {
    let mut o = GF0;
    for i in 0..16 {
        o[i] = (n[2 * i] as i64) + ((n[2 * i + 1] as i64) << 8);
    }
    o[15] &= 0x7fff;
    o
}

fn add(a: &Gf, b: &Gf) -> Gf {
    let mut o = GF0;
    for i in 0..16 {
        o[i] = a[i] + b[i];
    }
    o
}

fn sub(a: &Gf, b: &Gf) -> Gf {
    let mut o = GF0;
    for i in 0..16 {
        o[i] = a[i] - b[i];
    }
    o
}

fn mul(a: &Gf, b: &Gf) -> Gf {
    let mut t = [0i64; 31];
    for i in 0..16 {
        for j in 0..16 {
            t[i + j] += a[i] * b[j];
        }
    }
    for i in 0..15 {
        t[i] += 38 * t[i + 16];
    }
    let mut o = GF0;
    o.copy_from_slice(&t[..16]);
    car25519(&mut o);
    car25519(&mut o);
    o
}

fn sq(a: &Gf) -> Gf {
    mul(a, a)
}

fn inv25519(i: &Gf) -> Gf {
    let mut c = *i;
    for a in (0..=253).rev() {
        c = sq(&c);
        if a != 2 && a != 4 {
            c = mul(&c, i);
        }
    }
    c
}

fn pow2523(i: &Gf) -> Gf {
    let mut c = *i;
    for a in (0..=250).rev() {
        c = sq(&c);
        if a != 1 {
            c = mul(&c, i);
        }
    }
    c
}

fn neq25519(a: &Gf, b: &Gf) -> bool {
    !ct_eq_32(&pack25519(a), &pack25519(b))
}

fn par25519(a: &Gf) -> u8 {
    pack25519(a)[0] & 1
}

fn point_add(p: &mut [Gf; 4], q: &[Gf; 4]) {
    let a = sub(&p[1], &p[0]);
    let t = sub(&q[1], &q[0]);
    let a = mul(&a, &t);
    let b = add(&p[0], &p[1]);
    let t = add(&q[0], &q[1]);
    let b = mul(&b, &t);
    let c = mul(&p[3], &q[3]);
    let c = mul(&c, &D2);
    let d = mul(&p[2], &q[2]);
    let d = add(&d, &d);
    let e = sub(&b, &a);
    let f = sub(&d, &c);
    let g = add(&d, &c);
    let h = add(&b, &a);

    p[0] = mul(&e, &f);
    p[1] = mul(&h, &g);
    p[2] = mul(&g, &f);
    p[3] = mul(&e, &h);
}

fn cswap(p: &mut [Gf; 4], q: &mut [Gf; 4], b: i64) {
    for i in 0..4 {
        sel25519(&mut p[i], &mut q[i], b);
    }
}

fn scalarmult(q_in: &[Gf; 4], s: &[u8; 32]) -> [Gf; 4] {
    let mut p = [GF0, GF1, GF1, GF0];
    let mut q = *q_in;
    for i in (0..=255).rev() {
        let b = ((s[i / 8] >> (i & 7)) & 1) as i64;
        cswap(&mut p, &mut q, b);
        point_add(&mut q, &p);
        let p_copy = p;
        point_add(&mut p, &p_copy);
        cswap(&mut p, &mut q, b);
    }
    p
}

fn scalarbase(s: &[u8; 32]) -> [Gf; 4] {
    let q = [X_BASE, Y_BASE, GF1, mul(&X_BASE, &Y_BASE)];
    scalarmult(&q, s)
}

fn pack_point(p: &[Gf; 4]) -> [u8; 32] {
    let zi = inv25519(&p[2]);
    let tx = mul(&p[0], &zi);
    let ty = mul(&p[1], &zi);
    let mut r = pack25519(&ty);
    r[31] ^= par25519(&tx) << 7;
    r
}

fn unpackneg(p: &[u8; 32]) -> Option<[Gf; 4]> {
    if is_small_order(p) {
        return None;
    }
    let y = unpack25519(p);
    // Strictly require canonical y < 2^255 - 19 (re-packed y must match input's low 255 bits).
    let mut expected_y = *p;
    expected_y[31] &= 0x7f;
    if !ct_eq_32(&pack25519(&y), &expected_y) {
        return None;
    }

    let num = sub(&sq(&y), &GF1);
    let den = add(&mul(&D, &sq(&y)), &GF1);
    let den2 = sq(&den);
    let den4 = sq(&den2);
    let mut t = mul(&den4, &den2);
    t = mul(&t, &den);
    t = mul(&t, &num);
    t = pow2523(&t);
    t = mul(&t, &num);
    t = mul(&t, &den);
    t = mul(&t, &den);
    let mut x = mul(&t, &den);

    let chk = mul(&sq(&x), &den);
    if neq25519(&chk, &num) {
        x = mul(&x, &I_CONST);
    }
    let chk = mul(&sq(&x), &den);
    if neq25519(&chk, &num) {
        return None;
    }
    let sign = (p[31] >> 7) & 1;
    // RFC 8032 §5.1.3: if x == 0 and sign bit is 1, decoding MUST fail.
    if ct_eq_32(&pack25519(&x), &[0u8; 32]) && sign == 1 {
        return None;
    }
    if par25519(&x) == sign {
        x = sub(&GF0, &x);
    }
    let t_coord = mul(&x, &y);
    Some([x, y, GF1, t_coord])
}

fn is_canonical_scalar(s: &[u8; 32]) -> bool {
    for i in (0..32).rev() {
        if s[i] < L_ORDER[i] {
            return true;
        }
        if s[i] > L_ORDER[i] {
            return false;
        }
    }
    false
}

fn reduce_mod_l(h: &[u8; 64]) -> [u8; 32] {
    let mut x = [0i64; 64];
    for i in 0..64 {
        x[i] = h[i] as i64;
    }
    for i in (32..=63).rev() {
        let mut carry = 0i64;
        for j in (i - 32)..(i - 12) {
            x[j] += carry - 16 * x[i] * (L_ORDER[j - (i - 32)] as i64);
            carry = (x[j] + 128) >> 8;
            x[j] -= carry << 8;
        }
        x[i - 12] += carry;
        x[i] = 0;
    }
    let mut carry = 0i64;
    for j in 0..32 {
        x[j] += carry - (x[31] >> 4) * (L_ORDER[j] as i64);
        carry = x[j] >> 8;
        x[j] &= 255;
    }
    for j in 0..32 {
        x[j] -= carry * (L_ORDER[j] as i64);
    }
    let mut out = [0u8; 32];
    for i in 0..32 {
        if i < 31 {
            x[i + 1] += x[i] >> 8;
        }
        out[i] = (x[i] & 255) as u8;
    }
    out
}

/// Verify an RFC 8032 Ed25519 signature (strictly rejecting non-canonical S >= L,
/// non-canonical y encodings, x == 0 with sign == 1, and small-order A/R points).
pub fn verify(public_key: &[u8; 32], message: &[u8], signature: &[u8; 64]) -> bool {
    let mut r_bytes = [0u8; 32];
    r_bytes.copy_from_slice(&signature[0..32]);
    let mut s = [0u8; 32];
    s.copy_from_slice(&signature[32..64]);
    if !is_canonical_scalar(&s) || is_small_order(&r_bytes) {
        return false;
    }
    let Some(a_neg) = unpackneg(public_key) else {
        return false;
    };

    let mut hasher = Sha512::new();
    hasher.update(&r_bytes);
    hasher.update(public_key);
    hasher.update(message);
    let digest = hasher.finalize();
    let mut h_bytes = [0u8; 64];
    h_bytes.copy_from_slice(&digest);
    let h = reduce_mod_l(&h_bytes);

    let mut r_check = scalarmult(&a_neg, &h);
    let sb = scalarbase(&s);
    point_add(&mut r_check, &sb);
    let r_encoded = pack_point(&r_check);

    ct_eq_32(&r_encoded, &r_bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex_decode(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    fn verify_hex(pk: &str, msg_hex: &str, sig: &str) -> bool {
        let pk: [u8; 32] = hex_decode(pk).try_into().unwrap();
        let msg = hex_decode(msg_hex);
        let sig: [u8; 64] = hex_decode(sig).try_into().unwrap();
        verify(&pk, &msg, &sig)
    }

    #[test]
    fn verifies_rfc8032_official_test_vectors() {
        assert!(verify_hex(
            "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
            "",
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"
        ));
        assert!(verify_hex(
            "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
            "72",
            "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"
        ));
        assert!(verify_hex(
            "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025",
            "af82",
            "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a"
        ));
    }

    #[test]
    fn rejects_tampered_non_canonical_and_small_order_points() {
        let pk: [u8; 32] =
            hex_decode("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c")
                .try_into()
                .unwrap();
        let sig: [u8; 64] = hex_decode(
            "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
        )
        .try_into()
        .unwrap();
        assert!(!verify(&pk, &[0x73], &sig));

        let mut bad_sig = sig;
        bad_sig[0] ^= 0x01;
        assert!(!verify(&pk, &[0x72], &bad_sig));

        let mut bad_pk = pk;
        bad_pk[0] ^= 0x01;
        assert!(!verify(&bad_pk, &[0x72], &sig));

        let mut non_canonical = sig;
        non_canonical[32..64].copy_from_slice(&L_ORDER);
        assert!(!verify(&pk, &[0x72], &non_canonical));

        // Reject all 8 small-order public keys and small-order R
        for small in SMALL_ORDER_POINTS {
            assert!(!verify(&small, b"msg", &sig));
            let mut small_r = sig;
            small_r[0..32].copy_from_slice(&small);
            assert!(!verify(&pk, &[0x72], &small_r));
        }

        // Reject non-canonical y >= p (e.g., y = 2^255 - 19 = p)
        let mut non_canon_y = [0xffu8; 32];
        non_canon_y[0] = 0xed;
        non_canon_y[31] = 0x7f;
        assert!(unpackneg(&non_canon_y).is_none());

        // Reject y = 1 with sign bit 1 (x == 0, sign == 1)
        let mut x0_sign1 = [0u8; 32];
        x0_sign1[0] = 1;
        x0_sign1[31] = 0x80;
        assert!(unpackneg(&x0_sign1).is_none());
    }
}
