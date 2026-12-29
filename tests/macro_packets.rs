use easyfk_android_core::{
    build_record_chunk, macro_codec::*, Key, Op, Packet, RECORD_CHUNK_SIZE,
};

fn transport(record: &[u8], slot: usize) -> Vec<u8> {
    let mut received = Vec::new();
    for (i, chunk) in record.chunks(RECORD_CHUNK_SIZE).enumerate() {
        let raw = build_record_chunk(Op::WriteMacro, chunk, i as u8, Some(slot as u8), 42).unwrap();
        let packet = Packet::parse(&raw).unwrap();
        assert_eq!(usize::from(packet.length >> 5), slot);
        received.extend_from_slice(&packet.payload[..chunk.len()]);
    }
    received
}

#[test]
fn trigger_survives_transport_for_all_six_paddles() {
    for slot in 0..6 {
        for (trigger, interval, header) in [(0, 0, [0, 0]), (1, 40, [8, 0])] {
            let program = MacroProgram {
                steps: vec![MacroStep::released(25); 6],
                loop_interval_ms: interval,
                trigger,
            };
            let record = encode_macro_payload(&program).unwrap();
            assert_eq!(record[0], 32);
            let received = transport(&record, slot);
            assert_eq!(received.len(), record.len());
            assert_eq!(&received[1..3], &header);
            assert_eq!(received[2] & 0x80, 0);
            assert_eq!(decode_macro_record_auto(&received).unwrap(), Some(program));
        }
    }
}

#[test]
fn once_and_hold_preserve_steps_pauses_and_timing_on_all_six_paddles() {
    let layout = MaskLayout::x20_pro();
    let press = MacroStep {
        mask: layout.mask_for_keys(&[Key::A]),
        duration_ms: 80,
    };
    let repeat = MacroStep {
        mask: layout.mask_for_keys(&[Key::B]),
        duration_ms: 125,
    };
    let pause = MacroStep::released(35);
    for slot in 0..6 {
        // Once without a pause: no auto-appended neutral step on the wire.
        let once = MacroProgram {
            steps: vec![press.clone()],
            loop_interval_ms: 0,
            trigger: 0,
        };
        let record = encode_macro_payload(&once).unwrap();
        assert_eq!(&record[..3], &[7, 0, 0]);
        assert_eq!(record.len(), 3 + MACRO_STEP_SIZE);
        let received = transport(&record, slot);
        let decoded = decode_macro_record_auto(&received).unwrap().unwrap();
        assert_eq!(decoded, once);
        assert_eq!(decoded.steps.len(), 1);
        assert!(macro_record_matches(&received, &once));

        // User pauses and timings survive transport unchanged in both modes.
        let steps = vec![press.clone(), pause.clone(), repeat.clone()];
        let once_paused = MacroProgram {
            steps: steps.clone(),
            loop_interval_ms: 0,
            trigger: 0,
        };
        let record = encode_macro_payload(&once_paused).unwrap();
        assert_eq!(&record[..3], &[17, 0, 0]);
        assert_eq!(record.len(), 3 + steps.len() * MACRO_STEP_SIZE);
        let received = transport(&record, slot);
        let decoded = decode_macro_record_auto(&received).unwrap().unwrap();
        assert_eq!(decoded, once_paused);
        assert_eq!(decoded.steps[1], pause);
        assert_eq!(decoded.steps[1].duration_ms, 35);
        assert!(macro_record_matches(&received, &once_paused));

        let hold = MacroProgram {
            steps,
            loop_interval_ms: 40,
            trigger: 1,
        };
        let hold_record = encode_macro_payload(&hold).unwrap();
        assert_eq!(&hold_record[..3], &[17, 8, 0]);
        let hold_received = transport(&hold_record, slot);
        let hold_decoded = decode_macro_record_auto(&hold_received).unwrap().unwrap();
        assert_eq!(hold_decoded, hold);
        assert_eq!(hold_decoded.steps[1], pause);
        assert!(macro_record_matches(&hold_received, &hold));
    }
}

#[test]
fn legacy_test2_bit_one_once_records_are_rejected_for_rewrite_on_all_slots() {
    for slot in 0..6 {
        let once = MacroProgram {
            steps: vec![MacroStep::released(25), MacroStep::released(25)],
            loop_interval_ms: 0,
            trigger: 0,
        };
        let canonical = encode_macro_payload(&once).unwrap();
        for offset in [0, 1] {
            if offset == 0 {
                assert!(macro_record_matches(&canonical, &once));
            } else {
                let mut legacy = canonical.clone();
                legacy[2] |= 0x80; // test2 wrote Once with bit 7 set -> silent
                let received = transport(&legacy, slot);
                assert_eq!(received[2] & 0x80, 0x80);
                // Decode still reports Once from the zero interval, but the
                // record comparison rejects the legacy wire header so Apply
                // rewrites the slot.
                let decoded = decode_macro_record_auto(&received).unwrap().unwrap();
                assert_eq!(decoded.trigger, 0);
                assert_eq!(decoded.loop_interval_ms, 0);
                assert!(!macro_record_matches(&received, &once));
            }
        }
    }
}
