use easyfk_android_core::screen::{animation, encode_still_asset};

#[test]
fn animated_and_still_pixels_match_on_every_frame() {
    let frames: Vec<Vec<u8>> = match std::env::var("EASYFK_RGBA_TEST") {
        Ok(path) => std::fs::read(path).unwrap().chunks(51200).map(|x| x.to_vec()).collect(),
        Err(_) => (0..11u8).map(|i| [14, 69, 114 + i, 255].repeat(12800)).collect(),
    };
    let (data, meta) = animation(&frames, 70).unwrap();
    assert_eq!(meta[20], 7);
    assert_eq!(frames.len(), 11);
    for (i, rgba) in frames.iter().enumerate() {
        let pos = 2 + i * 16;
        let start = u32::from_le_bytes(data[pos..pos+4].try_into().unwrap()) as usize;
        let still = encode_still_asset(rgba).unwrap();
        assert!(data[start..start + 25600] == still[12..], "frame {i}");
    }
}
